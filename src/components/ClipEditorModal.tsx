import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  BookmarkPlus,
  ChevronLeft,
  ChevronRight,
  Download,
  FileUp,
  Film,
  History,
  Image as ImageIcon,
  Layers,
  ListPlus,
  Loader2,
  MessageSquareText,
  Mic,
  Pause,
  Play,
  Plus,
  Scissors,
  Search,
  Smile,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { ClipResult } from '../hooks/useFfmpegClipper';
import {
  appendRevisionCacheBuster,
  CaptionCaseMode,
  CaptionDisplayMode,
  CaptionFontFamily,
  CaptionLine,
  CaptionPresetId,
  CaptionStyleSettings,
  CaptionYPosition,
  ClipInsertionPosition,
  computeClipRenderSignature,
  DEFAULT_CAPTION_STYLE,
  GeneratedClip,
  getClipOriginBadge,
  RecentCaptionEntry,
  SequenceImageItem,
  SequenceItem,
  SequenceVideoItem,
  SPEAKER_ACCENT_HEX,
} from '../types/studio';
import { LUT_PRESET_OPTIONS, resolveLutCssFilter } from '../utils/brandKits';
import {
  applyCaptionCase,
  buildWeightedWordTimings,
  CAPTION_FONT_FAMILY_OPTIONS,
  CAPTION_FONT_SIZE_PRESETS,
  CAPTION_PRESET_OPTIONS,
  computeCaptionCenterRatio,
  ensureCaptionWords,
  expandCaptionDisplaySegments,
  resolveCaptionFontStack,
} from '../utils/captionCanvas';
import { normalizeCaptionsForClip } from '../utils/captionTiming';
import { scoreClipHookWindow, trimFillersAndDeadGaps } from '../utils/retentionHelpers';
import {
  analyzeActiveSpeakerFraming,
  DetectedSpeakerBox,
} from '../utils/activeSpeakerReframe';
import { ALL_EMOJIS, EMOJI_CATEGORIES, EmojiCategoryId } from '../utils/emojiCatalog';
import { parseSrtOrVtt } from '../utils/subtitleParser';
import {
  ASPECT_RATIO_OPTIONS,
  BestFramingPreset,
  clampGapPx,
  clampHeadroomPct,
  clampSpeakerHoldSec,
  clampZoom,
  CueTransitionMode,
  DEFAULT_SPEAKER_HOLD_SEC,
  evaluateFramingAtTime,
  ExportSettings,
  fitSegmentsToTrimRange,
  FramingMode,
  FramingSegment,
  LowConfidenceFallback,
  resolveCanvasDimensions,
  SafeZonePlatform,
} from '../utils/exportPresets';
import {
  detectBadIntroFrames,
  IntroFrameAnalysis,
} from '../utils/introFrameGuard';
import { detectActiveVideoBounds } from '../utils/letterboxDetect';
import { clamp, formatBytes, formatTimecode, roundSeconds } from '../utils/time';
import {
  splitRangeIntoTranscribeChunks,
  transcribeClipChunks,
} from '../utils/videoAnalysis';
import { FramingControls } from './FramingControls';
import { FramingSegmentsBar } from './FramingSegmentsBar';
import { SplitScreenPreview } from './SplitScreenPreview';
import { VideoCropOverlay } from './VideoCropOverlay';

import {
  applyBrandKitToClip,
  loadBrandKits,
  type BrandKit,
} from '../utils/brandKits';

type EditorTab = 'framing' | 'captions' | 'style' | 'emojis' | 'insertions';

const EMOJIS_PER_PAGE = 64;

interface ClipEditorModalProps {
  clip: GeneratedClip;
  sourceFile: File;
  sourceUrl: string;
  sourceDuration: number;
  sourceWidth: number;
  sourceHeight: number;
  geminiApiKey: string;
  recentCaptions: RecentCaptionEntry[];
  isRendering: boolean;
  isCanceling: boolean;
  renderProgress: number;
  renderStatus: string;
  onClose: () => void;
  onSave: (updated: GeneratedClip) => void;
  onQueueClip: (updated: GeneratedClip) => void;
  onExportClip: (updated: GeneratedClip) => Promise<ClipResult | null>;
  onCancelExport: () => void;
  onExtractAudioWav: (file: File, startSec: number, endSec: number) => Promise<Blob>;
  onExtractAudioChunks?: (
    file: File,
    ranges: Array<{ startSec: number; endSec: number }>,
    options?: {
      onChunkExtracted?: (index: number, total: number, blob: Blob) => void;
    }
  ) => Promise<Blob[]>;
  onCancelAudioExtraction: () => void;
  onSaveRecentCaption: (text: string) => void;
  onRemoveRecentCaption: (id: string) => void;
  onClearRecentCaptions: () => void;
  onApplyStyleToAll?: (
    templateClip: GeneratedClip,
    respectOverrides: boolean,
    options?: { seedCaptionsFromOverlap?: boolean; queueReRender?: boolean }
  ) => void;
}

function probeVideoMeta(url: string): Promise<{ duration: number }> {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    let done = false;
    const finish = (duration: number) => {
      if (done) return;
      done = true;
      v.removeAttribute('src');
      v.load();
      resolve({ duration });
    };
    const timer = window.setTimeout(() => finish(0), 5000);
    v.onloadedmetadata = () => {
      window.clearTimeout(timer);
      finish(Number.isFinite(v.duration) ? roundSeconds(v.duration) : 0);
    };
    v.onerror = () => {
      window.clearTimeout(timer);
      finish(0);
    };
    v.src = url;
  });
}

export const ClipEditorModal = React.memo(function ClipEditorModal({
  clip,
  sourceFile,
  sourceUrl,
  sourceDuration,
  sourceWidth,
  sourceHeight,
  geminiApiKey,
  recentCaptions,
  isRendering,
  isCanceling,
  renderProgress,
  renderStatus,
  onClose,
  onSave,
  onQueueClip,
  onExportClip,
  onCancelExport,
  onExtractAudioWav,
  onExtractAudioChunks,
  onCancelAudioExtraction,
  onSaveRecentCaption,
  onRemoveRecentCaption,
  onClearRecentCaptions,
  onApplyStyleToAll,
}: ClipEditorModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastTimeFlushRef = useRef(0);
  const transcribeCanceledRef = useRef(false);
  const transcribeAbortRef = useRef<AbortController | null>(null);

  const [activeTab, setActiveTab] = useState<EditorTab>('framing');
  const [title, setTitle] = useState(clip.title);
  const [startSec, setStartSec] = useState(clip.startSec);
  const [endSec, setEndSec] = useState(clip.endSec);
  const [settings, setSettings] = useState<ExportSettings>(() => ({
    ...clip.settings,
    framingSegments: fitSegmentsToTrimRange(
      clip.settings.framingSegments,
      clip.startSec,
      clip.endSec,
      clip.settings.focusX,
      clip.settings.framingMode
    ),
  }));
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(
    clip.settings.framingSegments[0]?.id ?? null
  );
  const [safeZoneOverlay, setSafeZoneOverlay] = useState<SafeZonePlatform>(
    clip.settings.safeZonePreset ?? 'off'
  );
  const [hasStyleOverride, setHasStyleOverride] = useState<boolean>(
    Boolean(clip.hasStyleOverride)
  );
  const [isDetectingBars, setIsDetectingBars] = useState(false);
  const [isAutoReframing, setIsAutoReframing] = useState(false);
  const [autoReframeProgress, setAutoReframeProgress] = useState(0);
  const [autoReframeStatus, setAutoReframeStatus] = useState<string | null>(null);
  const [prevSegmentsBackup, setPrevSegmentsBackup] = useState<FramingSegment[] | null>(null);
  const [detectedFaces, setDetectedFaces] = useState<DetectedSpeakerBox[]>([]);
  const [introAnalysis, setIntroAnalysis] = useState<IntroFrameAnalysis | null>(null);
  const [isScanningIntro, setIsScanningIntro] = useState(false);
  const [introTrimNotice, setIntroTrimNotice] = useState<string | null>(null);
  const [trimIntroSec, setTrimIntroSec] = useState<number>(clip.trimIntroSec ?? 0);
  const [captionsOffsetAppliedSec, setCaptionsOffsetAppliedSec] = useState<number>(
    clip.captionsOffsetAppliedSec ?? 0
  );
  const introScanAbortRef = useRef<AbortController | null>(null);
  const reframeAbortRef = useRef<AbortController | null>(null);

  const [captions, setCaptions] = useState<CaptionLine[]>(() => clip.captions);
  const [burnCaptions, setBurnCaptions] = useState<boolean>(clip.burnCaptions);
  const [captionStyle, setCaptionStyle] = useState<CaptionStyleSettings>(
    () => clip.captionStyle ?? DEFAULT_CAPTION_STYLE
  );
  const [activeCaptionId, setActiveCaptionId] = useState<string | null>(
    clip.captions[clip.captions.length - 1]?.id ?? null
  );
  const [expandedWordsCaptionId, setExpandedWordsCaptionId] = useState<string | null>(null);
  const [transcribePhase, setTranscribePhase] = useState<'extracting' | 'transcribing' | null>(null);
  const [transcribeStatusText, setTranscribeStatusText] = useState<string>('');
  const [transcribeElapsedSec, setTranscribeElapsedSec] = useState(0);
  const [captionError, setCaptionError] = useState<string | null>(null);
  const [subtitleNotice, setSubtitleNotice] = useState<string | null>(null);
  const subtitleInputRef = useRef<HTMLInputElement | null>(null);
  const isTranscribing = transcribePhase !== null;

  const [emojiCategory, setEmojiCategory] = useState<EmojiCategoryId>('smileys');
  const [emojiSearch, setEmojiSearch] = useState('');
  const [emojiPage, setEmojiPage] = useState(0);
  const [emojiToast, setEmojiToast] = useState<string | null>(null);

  const [insertions, setInsertions] = useState<SequenceItem[]>(() => clip.insertions);
  const [insertionPlacement, setInsertionPlacement] = useState<ClipInsertionPosition>(
    clip.insertionPlacement
  );
  const [duckUnderlyingAudio, setDuckUnderlyingAudio] = useState<boolean>(clip.duckUnderlyingAudio);

  const [currentTime, setCurrentTime] = useState(clip.startSec);
  const [isPlaying, setIsPlaying] = useState(false);
  const [exportResult, setExportResult] = useState(clip.exportResult);
  const [lastExportSignature, setLastExportSignature] = useState<string | null>(
    clip.renderedSignature ?? null
  );
  const [lastExportRevision, setLastExportRevision] = useState<number | null>(
    clip.renderedRevision ?? clip.exportResult?.renderRevision ?? null
  );
  const [exportedInSession, setExportedInSession] = useState<boolean>(false);

  // Clear cached face overlay boxes whenever switching clips so stale detections never persist across cuts.
  useEffect(() => {
    setDetectedFaces([]);
    setTrimIntroSec(clip.trimIntroSec ?? 0);
    setCaptionsOffsetAppliedSec(clip.captionsOffsetAppliedSec ?? 0);
    setExportedInSession(false);
  }, [clip.id, clip.trimIntroSec, clip.captionsOffsetAppliedSec]);

  useEffect(() => {
    setExportResult(clip.exportResult);
    setLastExportSignature(clip.renderedSignature ?? null);
    setLastExportRevision(clip.renderedRevision ?? clip.exportResult?.renderRevision ?? null);
  }, [clip.exportResult, clip.id, clip.renderedRevision, clip.renderedSignature]);

  const clipDur = Math.max(0.1, roundSeconds(endSec - startSec));
  const clipOffset = Math.max(0, currentTime - startSec);
  const cutawayTotalDur = useMemo(
    () =>
      roundSeconds(
        insertions.reduce(
          (sum, it) =>
            sum + (it.kind === 'image' ? Math.max(0.5, it.durationSec) : Math.max(0.2, it.endSec - it.startSec)),
          0
        )
      ),
    [insertions]
  );
  const assembledTotalDur = clip.captionsAreAssembled
    ? clipDur
    : roundSeconds(clipDur + cutawayTotalDur);

  // Seek preview to clip start when modal opens
  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      video.currentTime = clip.startSec;
    }
  }, [clip.startSec]);

  // Live elapsed timer during transcription
  useEffect(() => {
    if (!transcribePhase) {
      setTranscribeElapsedSec(0);
      return;
    }
    const start = Date.now();
    const id = window.setInterval(() => {
      setTranscribeElapsedSec(Math.floor((Date.now() - start) / 1000));
    }, 500);
    return () => window.clearInterval(id);
  }, [transcribePhase]);

  // Cancel any in-flight audio extraction, transcription upload, or auto-reframe on modal unmount
  useEffect(() => {
    return () => {
      transcribeCanceledRef.current = true;
      transcribeAbortRef.current?.abort();
      transcribeAbortRef.current = null;
      reframeAbortRef.current?.abort();
      reframeAbortRef.current = null;
      onCancelAudioExtraction();
    };
  }, [onCancelAudioExtraction]);

  // Close on Escape
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isRendering) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isRendering, onClose]);

  // Throttled playhead sync (~10Hz) so video playback never stutters React
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const handleTimeUpdate = () => {
      const t = video.currentTime;
      if (isPlaying && t >= endSec) {
        video.pause();
        video.currentTime = startSec;
        setCurrentTime(startSec);
        setIsPlaying(false);
        return;
      }
      const now = performance.now();
      if (now - lastTimeFlushRef.current >= 100) {
        lastTimeFlushRef.current = now;
        setCurrentTime(t);
      }
    };

    const handlePause = () => {
      setIsPlaying(false);
      setCurrentTime(video.currentTime);
    };

    video.addEventListener('timeupdate', handleTimeUpdate);
    video.addEventListener('pause', handlePause);
    video.addEventListener('ended', handlePause);
    return () => {
      video.removeEventListener('timeupdate', handleTimeUpdate);
      video.removeEventListener('pause', handlePause);
      video.removeEventListener('ended', handlePause);
    };
  }, [endSec, isPlaying, startSec]);

  const seekPreview = useCallback(
    (target: number) => {
      const video = videoRef.current;
      const clamped = clamp(target, 0, Math.max(sourceDuration, endSec));
      if (video) video.currentTime = clamped;
      setCurrentTime(clamped);
    },
    [endSec, sourceDuration]
  );

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (isPlaying) {
      video.pause();
      setIsPlaying(false);
    } else {
      if (video.currentTime < startSec || video.currentTime >= endSec - 0.05) {
        video.currentTime = startSec;
      }
      setIsPlaying(true);
      void video.play();
    }
  };

  // Lightweight, non-blocking scan of the first 2s for dark/flat/glitch/static opening frames.
  useEffect(() => {
    if (!sourceUrl || endSec - startSec < 1) return;
    introScanAbortRef.current?.abort();
    const controller = new AbortController();
    introScanAbortRef.current = controller;
    setIsScanningIntro(true);
    void detectBadIntroFrames({
      videoUrl: sourceUrl,
      startSec,
      endSec,
      signal: controller.signal,
    })
      .then((res) => {
        if (!controller.signal.aborted) {
          setIntroAnalysis(res);
        }
      })
      .finally(() => {
        if (introScanAbortRef.current === controller) {
          introScanAbortRef.current = null;
          setIsScanningIntro(false);
        }
      });
    return () => {
      controller.abort();
    };
    // Run once when the clip opens (manual button lets users re-scan after adjusting trim).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id, sourceUrl]);

  const applyIntroTrim = useCallback(
    (targetStartSec: number) => {
      const nextStart = roundSeconds(clamp(targetStartSec, 0, Math.max(0, endSec - 0.5)));
      const delta = roundSeconds(nextStart - startSec);
      if (delta <= 0.04) return;
      setDetectedFaces([]);
      setStartSec(nextStart);
      setSettings((prev) => ({
        ...prev,
        framingSegments: fitSegmentsToTrimRange(
          prev.framingSegments,
          nextStart,
          endSec,
          prev.focusX,
          prev.framingMode
        ),
      }));
      setCaptions((prev) =>
        prev
          .map((line) => {
            const ns = roundSeconds(Math.max(0, line.startSec - delta));
            const ne = roundSeconds(Math.max(0, line.endSec - delta));
            if (ne <= 0.08) return null;
            const words = line.words
              ?.map((w) => ({
                ...w,
                startSec: roundSeconds(Math.max(ns, w.startSec - delta)),
                endSec: roundSeconds(Math.max(ns + 0.04, Math.min(ne, w.endSec - delta))),
              }))
              .filter((w) => w.endSec > w.startSec);
            return {
              ...line,
              startSec: ns,
              endSec: Math.max(ns + 0.1, ne),
              ...(words && words.length > 0 ? { words } : {}),
            };
          })
          .filter((l): l is CaptionLine => l !== null)
      );
      setIntroAnalysis(null);
      setTrimIntroSec((prev) => roundSeconds(prev + delta));
      setCaptionsOffsetAppliedSec((prev) => roundSeconds(prev + delta));
      setIntroTrimNotice(`Trimmed ${delta.toFixed(2)}s bad intro`);
      seekPreview(nextStart);
    },
    [endSec, seekPreview, startSec]
  );

  const handleTrimDeadIntro = useCallback(async () => {
    setIntroTrimNotice(null);
    if (introAnalysis?.hasBadIntro && introAnalysis.suggestedStartSec > startSec + 0.05) {
      applyIntroTrim(introAnalysis.suggestedStartSec);
      return;
    }
    if (!sourceUrl || isScanningIntro) return;
    introScanAbortRef.current?.abort();
    const controller = new AbortController();
    introScanAbortRef.current = controller;
    setIsScanningIntro(true);
    try {
      const res = await detectBadIntroFrames({
        videoUrl: sourceUrl,
        startSec,
        endSec,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setIntroAnalysis(res);
      if (res.hasBadIntro && res.suggestedStartSec > startSec + 0.05) {
        applyIntroTrim(res.suggestedStartSec);
      } else {
        setIntroTrimNotice('Opening frames look clean');
      }
    } finally {
      if (introScanAbortRef.current === controller) {
        introScanAbortRef.current = null;
      }
      setIsScanningIntro(false);
    }
  }, [applyIntroTrim, endSec, introAnalysis, isScanningIntro, sourceUrl, startSec]);

  const buildUpdatedClip = useCallback(
    (): GeneratedClip => ({
      ...clip,
      title: title.trim() || clip.title,
      startSec,
      endSec,
      trimIntroSec,
      captionsOffsetAppliedSec,
      settings: {
        ...settings,
        safeZonePreset: safeZoneOverlay,
      },
      captions,
      burnCaptions,
      captionStyle,
      insertions,
      insertionPlacement,
      duckUnderlyingAudio,
      hasStyleOverride,
      exportResult,
    }),
    [
      burnCaptions,
      captionStyle,
      captions,
      captionsOffsetAppliedSec,
      clip,
      duckUnderlyingAudio,
      endSec,
      exportResult,
      hasStyleOverride,
      insertionPlacement,
      insertions,
      safeZoneOverlay,
      settings,
      startSec,
      title,
      trimIntroSec,
    ]
  );

  const evaluatedFraming = useMemo(
    () => evaluateFramingAtTime(currentTime, settings, sourceWidth, sourceHeight),
    [currentTime, settings, sourceHeight, sourceWidth]
  );

  const previewCanvasDims = useMemo(
    () => resolveCanvasDimensions(settings, sourceWidth || 1280, sourceHeight || 720),
    [settings, sourceHeight, sourceWidth]
  );

  // Use the exact same normalized caption array as the ASS exporter so Draft preview stays word-locked.
  const normalizedPreviewCaptions = useMemo(
    () =>
      normalizeCaptionsForClip(captions, {
        clipStartSec: startSec,
        trimIntroSec,
        captionsOffsetAppliedSec,
        clipDuration: clipDur,
        captionsAreAssembled: clip.captionsAreAssembled,
      }).captions,
    [captions, captionsOffsetAppliedSec, clip.captionsAreAssembled, clipDur, startSec, trimIntroSec]
  );

  const expandedPreviewSegments = useMemo(
    () =>
      burnCaptions
        ? expandCaptionDisplaySegments(
            normalizedPreviewCaptions,
            captionStyle.displayMode,
            captionStyle.preset,
            60,
            clipDur
          )
        : [],
    [burnCaptions, captionStyle.displayMode, captionStyle.preset, clipDur, normalizedPreviewCaptions]
  );

  const activeCaptionSegment = useMemo(() => {
    if (!burnCaptions || expandedPreviewSegments.length === 0) return null;
    return (
      expandedPreviewSegments.find(
        (seg) => clipOffset >= seg.startSec && clipOffset <= seg.endSec
      ) ?? null
    );
  }, [burnCaptions, clipOffset, expandedPreviewSegments]);

  const activeTimedImageCutaway = useMemo(() => {
    return (
      insertions.find(
        (it): it is SequenceImageItem =>
          it.kind === 'image' &&
          typeof it.insertAtSec === 'number' &&
          clipOffset >= it.insertAtSec &&
          clipOffset <= it.insertAtSec + Math.max(0.5, it.durationSec)
      ) ?? null
    );
  }, [clipOffset, insertions]);

  // Framing segment handlers
  const handleSelectSegment = useCallback(
    (seg: FramingSegment) => {
      setSelectedSegmentId(seg.id);
      setDetectedFaces([]);
      seekPreview(seg.startSec);
    },
    [seekPreview]
  );

  const draftSignature = useMemo(
    () => computeClipRenderSignature(buildUpdatedClip()),
    [buildUpdatedClip]
  );
  const currentRenderRevision = clip.renderRevision ?? 1;
  const revisionMatches =
    lastExportRevision !== null
      ? lastExportRevision === currentRenderRevision
      : currentRenderRevision <= 1;
  const signatureMatches =
    !lastExportSignature || lastExportSignature === draftSignature;
  const blockedByDirtyFlag = Boolean(clip.isDirty && !exportedInSession);
  const activeExportRevision =
    lastExportRevision ?? exportResult?.renderRevision ?? currentRenderRevision;
  const nextExportRevision =
    lastExportRevision !== null && (!signatureMatches || !revisionMatches || blockedByDirtyFlag)
      ? Math.max(currentRenderRevision, lastExportRevision) + (revisionMatches ? 1 : 0)
      : currentRenderRevision;
  const isExportCurrent = Boolean(
    exportResult?.url &&
      !isRendering &&
      !blockedByDirtyFlag &&
      signatureMatches &&
      revisionMatches
  );
  const isExportOutdated = Boolean(
    exportResult?.url &&
      (blockedByDirtyFlag || !signatureMatches || !revisionMatches)
  );

  const handleSplitAtPlayhead = useCallback(() => {
    const splitTime = roundSeconds(clamp(currentTime, startSec, endSec));
    let createdId: string | null = null;
    setSettings((prev) => {
      const sorted = [...prev.framingSegments].sort((a, b) => a.startSec - b.startSec);
      const targetIdx = sorted.findIndex(
        (s) => splitTime > s.startSec + 0.3 && splitTime < s.endSec - 0.3
      );
      if (targetIdx < 0) return prev;
      const target = sorted[targetIdx];
      createdId = `seg-${Date.now()}-${Math.round(splitTime * 100)}`;
      const next = [
        ...sorted.slice(0, targetIdx),
        { ...target, endSec: splitTime },
        {
          id: createdId,
          startSec: splitTime,
          endSec: target.endSec,
          focusX: target.focusX,
          topFocusX: target.topFocusX ?? 25,
          bottomFocusX: target.bottomFocusX ?? 75,
          offsetY: target.offsetY ?? 0,
          topOffsetY: target.topOffsetY ?? 0,
          bottomOffsetY: target.bottomOffsetY ?? 0,
          zoom: target.zoom ?? 1,
          topZoom: target.topZoom ?? 1,
          bottomZoom: target.bottomZoom ?? 1,
          punchInZoom: target.punchInZoom,
          splitDivider: target.splitDivider,
          splitGapPx: target.splitGapPx,
          cinemaVignette: target.cinemaVignette,
          confidence: target.confidence,
          mode: target.mode,
        },
        ...sorted.slice(targetIdx + 1),
      ];
      return { ...prev, framingSegments: next };
    });
    if (createdId) setSelectedSegmentId(createdId);
  }, [currentTime, endSec, startSec]);

  const handleDeleteSegment = useCallback((segmentId: string) => {
    setSettings((prev) => {
      const sorted = [...prev.framingSegments].sort((a, b) => a.startSec - b.startSec);
      if (sorted.length <= 1) return prev;
      const idx = sorted.findIndex((s) => s.id === segmentId);
      if (idx < 0) return prev;
      const removed = sorted[idx];
      const next = sorted.filter((s) => s.id !== segmentId);
      if (idx > 0) {
        next[idx - 1] = { ...next[idx - 1], endSec: removed.endSec };
      } else if (next.length > 0) {
        next[0] = { ...next[0], startSec: removed.startSec };
      }
      return { ...prev, framingSegments: next };
    });
  }, []);

  const handleResetSegments = useCallback(() => {
    const resetSeg: FramingSegment = {
      id: 'seg-1',
      startSec,
      endSec,
      focusX: evaluatedFraming.focusX,
      topFocusX: evaluatedFraming.topFocusX,
      bottomFocusX: evaluatedFraming.bottomFocusX,
      offsetY: evaluatedFraming.offsetY,
      mode: evaluatedFraming.framingMode,
    };
    setSettings((prev) => ({
      ...prev,
      focusX: resetSeg.focusX,
      topFocusX: resetSeg.topFocusX,
      bottomFocusX: resetSeg.bottomFocusX,
      offsetY: resetSeg.offsetY,
      framingMode: resetSeg.mode,
      framingSegments: [resetSeg],
    }));
    setSelectedSegmentId(resetSeg.id);
  }, [endSec, evaluatedFraming, startSec]);

  const handleUpdateSegmentFocusX = useCallback((segmentId: string, focusX: number) => {
    const clampedX = Math.round(clamp(focusX, 0, 100));
    setSettings((prev) => ({
      ...prev,
      focusX: clampedX,
      framingSegments: prev.framingSegments.map((s) =>
        s.id === segmentId ? { ...s, focusX: clampedX } : s
      ),
    }));
  }, []);

  const handleUpdateSegmentSplitFocusX = useCallback(
    (segmentId: string, half: 'top' | 'bottom', focusX: number) => {
      const clampedX = Math.round(clamp(focusX, 0, 100));
      setSettings((prev) => ({
        ...prev,
        ...(half === 'top' ? { topFocusX: clampedX } : { bottomFocusX: clampedX }),
        framingSegments: prev.framingSegments.map((s) =>
          s.id === segmentId
            ? {
                ...s,
                ...(half === 'top' ? { topFocusX: clampedX } : { bottomFocusX: clampedX }),
              }
            : s
        ),
      }));
    },
    []
  );

  const handleUpdateSegmentOffsetY = useCallback((segmentId: string, offsetY: number) => {
    const clampedY = Math.round(clamp(offsetY, -100, 100));
    setSettings((prev) => ({
      ...prev,
      offsetY: clampedY,
      framingSegments: prev.framingSegments.map((s) =>
        s.id === segmentId ? { ...s, offsetY: clampedY } : s
      ),
    }));
  }, []);

  const handleUpdateSegmentSplitZoom = useCallback(
    (segmentId: string, half: 'top' | 'bottom', zoom: number) => {
      const safeZoom = clampZoom(zoom);
      setSettings((prev) => ({
        ...prev,
        ...(half === 'top' ? { topZoom: safeZoom } : { bottomZoom: safeZoom }),
        framingSegments: prev.framingSegments.map((s) =>
          s.id === segmentId
            ? {
                ...s,
                ...(half === 'top' ? { topZoom: safeZoom } : { bottomZoom: safeZoom }),
              }
            : s
        ),
      }));
    },
    []
  );

  const handleUpdateSegmentSplitOffsetY = useCallback(
    (segmentId: string, half: 'top' | 'bottom', offsetY: number) => {
      const clampedY = Math.round(clamp(offsetY, -100, 100));
      setSettings((prev) => ({
        ...prev,
        ...(half === 'top' ? { topOffsetY: clampedY } : { bottomOffsetY: clampedY }),
        framingSegments: prev.framingSegments.map((s) =>
          s.id === segmentId
            ? {
                ...s,
                ...(half === 'top' ? { topOffsetY: clampedY } : { bottomOffsetY: clampedY }),
              }
            : s
        ),
      }));
    },
    []
  );

  const handleUpdateSegmentEditorial = useCallback(
    (
      segmentId: string,
      patch: Partial<
        Pick<
          FramingSegment,
          'zoom' | 'punchInZoom' | 'splitDivider' | 'splitGapPx' | 'cinemaVignette'
        >
      >
    ) => {
      const normalizedPatch = {
        ...patch,
        ...(patch.zoom !== undefined ? { zoom: clampZoom(patch.zoom) } : {}),
        ...(patch.splitGapPx !== undefined ? { splitGapPx: clampGapPx(patch.splitGapPx) } : {}),
      };
      setSettings((prev) => ({
        ...prev,
        ...normalizedPatch,
        framingSegments: prev.framingSegments.map((s) =>
          s.id === segmentId ? { ...s, ...normalizedPatch } : s
        ),
      }));
    },
    []
  );

  const handleApplyBestPreset = useCallback((preset: BestFramingPreset) => {
    setDetectedFaces([]);
    setSafeZoneOverlay(preset.safeZonePreset);
    setSettings((prev) => ({
      ...prev,
      aspectRatio: preset.aspectRatio,
      framingMode: preset.framingMode,
      focusX: preset.focusX,
      topFocusX: preset.topFocusX,
      bottomFocusX: preset.bottomFocusX,
      offsetY: preset.offsetY,
      topOffsetY: preset.topOffsetY,
      bottomOffsetY: preset.bottomOffsetY,
      zoom: preset.zoom,
      topZoom: preset.topZoom,
      bottomZoom: preset.bottomZoom,
      punchInZoom: preset.punchInZoom,
      splitDivider: preset.splitDivider,
      splitGapPx: preset.splitGapPx,
      cinemaVignette: preset.cinemaVignette,
      headroomPct: clampHeadroomPct(preset.headroomPct),
      splitForced: Boolean(preset.splitForced),
      cueTransitionMode: preset.cueTransitionMode,
      safeZonePreset: preset.safeZonePreset,
      framingSegments: prev.framingSegments.map((s) => ({
        ...s,
        mode: preset.framingMode,
        topFocusX: preset.framingMode === 'split' ? preset.topFocusX : s.topFocusX,
        bottomFocusX: preset.framingMode === 'split' ? preset.bottomFocusX : s.bottomFocusX,
        offsetY: preset.offsetY,
        topOffsetY: preset.topOffsetY,
        bottomOffsetY: preset.bottomOffsetY,
        zoom: preset.zoom,
        topZoom: preset.topZoom,
        bottomZoom: preset.bottomZoom,
        punchInZoom: preset.punchInZoom,
        splitDivider: preset.splitDivider,
        splitGapPx: preset.splitGapPx,
        cinemaVignette: preset.cinemaVignette,
        splitForced: Boolean(preset.splitForced),
      })),
    }));
  }, []);

  const handleUpdateSegmentMode = useCallback((segmentId: string, mode: FramingMode) => {
    setSettings((prev) => ({
      ...prev,
      framingMode: mode,
      splitForced: mode === 'split',
      framingSegments: prev.framingSegments.map((s) =>
        s.id === segmentId
          ? {
              ...s,
              mode,
              splitForced: mode === 'split',
              topFocusX: s.topFocusX ?? 25,
              bottomFocusX: s.bottomFocusX ?? 75,
              offsetY: s.offsetY ?? 0,
            }
          : s
      ),
    }));
  }, []);

  const handlePreviewFocusXSelect = useCallback(
    (nextFocusX: number) => {
      const activeId =
        selectedSegmentId ?? evaluatedFraming.activeSegmentId ?? settings.framingSegments[0]?.id;
      const clampedX = Math.round(clamp(nextFocusX, 0, 100));
      setSettings((prev) => ({
        ...prev,
        focusX: clampedX,
        framingSegments: prev.framingSegments.map((s) =>
          s.id === activeId
            ? {
                ...s,
                focusX: clampedX,
                mode: s.mode === 'letterbox' || s.mode === 'blur-fit' ? s.mode : 'crop',
              }
            : s
        ),
      }));
    },
    [evaluatedFraming.activeSegmentId, selectedSegmentId, settings.framingSegments]
  );

  const handlePreviewOffsetYSelect = useCallback(
    (nextOffsetY: number) => {
      const activeId =
        selectedSegmentId ?? evaluatedFraming.activeSegmentId ?? settings.framingSegments[0]?.id;
      const clampedY = Math.round(clamp(nextOffsetY, -100, 100));
      setSettings((prev) => ({
        ...prev,
        offsetY: clampedY,
        framingSegments: prev.framingSegments.map((s) =>
          s.id === activeId ? { ...s, offsetY: clampedY } : s
        ),
      }));
    },
    [evaluatedFraming.activeSegmentId, selectedSegmentId, settings.framingSegments]
  );

  const handleToggleStripBars = useCallback(
    async (enabled: boolean) => {
      if (!enabled) {
        setSettings((prev) => ({ ...prev, stripSourceBars: false }));
        return;
      }
      setSettings((prev) => ({ ...prev, stripSourceBars: true }));
      if (settings.sourceCropRect || sourceDuration <= 0) return;
      setIsDetectingBars(true);
      try {
        const bounds = await detectActiveVideoBounds(sourceUrl, sourceDuration);
        setSettings((prev) => ({
          ...prev,
          stripSourceBars: true,
          sourceCropRect: bounds,
        }));
      } finally {
        setIsDetectingBars(false);
      }
    },
    [settings.sourceCropRect, sourceDuration, sourceUrl]
  );

  const handleAutoReframe = useCallback(async () => {
    if (isAutoReframing || endSec <= startSec) return;
    reframeAbortRef.current?.abort();
    const controller = new AbortController();
    reframeAbortRef.current = controller;

    setPrevSegmentsBackup(settings.framingSegments.map((s) => ({ ...s })));
    setIsAutoReframing(true);
    setAutoReframeProgress(4);
    setAutoReframeStatus('Analyzing frames locally for active speaker...');

    try {
      const requestedMode: 'crop' | 'split' =
        settings.framingMode === 'split' ? 'split' : 'crop';
      const targetAspectRatio =
        settings.aspectRatio === 'original' ? '9:16' : settings.aspectRatio;
      const result = await analyzeActiveSpeakerFraming({
        videoUrl: sourceUrl,
        startSec,
        endSec,
        defaultOffsetY: settings.offsetY ?? 0,
        fallbackFocusX: settings.focusX,
        topFocusX: settings.topFocusX ?? 25,
        bottomFocusX: settings.bottomFocusX ?? 75,
        preferredMode: requestedMode,
        targetAspectRatio,
        minCutDurationSec: clampSpeakerHoldSec(settings.speakerHoldSec),
        headroomPct: clampHeadroomPct(settings.headroomPct),
        lowConfidenceFallback: settings.lowConfidenceFallback ?? 'hold',
        signal: controller.signal,
        onProgress: (pct, detail) => {
          setAutoReframeProgress(pct);
          setAutoReframeStatus(detail);
        },
      });
      if (controller.signal.aborted) return;

      setDetectedFaces(result.detectedFaces ?? []);
      setSettings((prev) => ({
        ...prev,
        framingMode: result.effectiveMode,
        aspectRatio: prev.aspectRatio === 'original' ? '9:16' : prev.aspectRatio,
        focusX: result.segments[0]?.focusX ?? prev.focusX,
        topFocusX: result.splitTopFocusX,
        bottomFocusX: result.splitBottomFocusX,
        offsetY: result.recommendedOffsetY,
        detectedSpeakerCount: result.detectedSpeakerCount,
        splitForced: false,
        framingSegments: result.segments,
      }));
      setSelectedSegmentId(result.segments[0]?.id ?? null);
      const engineLabel =
        result.method === 'face-audio'
          ? 'face + mouth motion + audio energy'
          : result.method === 'face-motion'
            ? 'face + mouth motion'
            : 'peak-cluster motion + framing';
      const seamPart =
        result.seamAvoidedCount > 0
          ? ` Avoided ${result.seamAvoidedCount} face-splitting seam${result.seamAvoidedCount === 1 ? '' : 's'}.`
          : '';
      if (result.effectiveMode === 'split') {
        setAutoReframeStatus(
          `Split 2 speakers into separate panes (${result.splitTopFocusX}% / ${result.splitBottomFocusX}%) using ${engineLabel} (${result.samplesAnalyzed} frames).${seamPart}`
        );
      } else if (result.fallbackFromSplit) {
        setAutoReframeStatus(
          `Only 1 speaker reliably detected — fell back to single-speaker Crop (${result.segments.length} cut(s)) using ${engineLabel}.${seamPart}`
        );
      } else {
        setAutoReframeStatus(
          `Applied ${result.segments.length} speaker cut(s) using ${engineLabel} (${result.samplesAnalyzed} frames). Headroom guard Y ${result.recommendedOffsetY}%.${seamPart}`
        );
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        setAutoReframeStatus('Auto-reframe canceled.');
      } else {
        setPrevSegmentsBackup(null);
        setAutoReframeStatus(
          err instanceof Error ? err.message : 'Auto-reframe failed on this source.'
        );
      }
    } finally {
      if (reframeAbortRef.current === controller) {
        reframeAbortRef.current = null;
      }
      setIsAutoReframing(false);
    }
  }, [
    endSec,
    isAutoReframing,
    settings.aspectRatio,
    settings.bottomFocusX,
    settings.focusX,
    settings.framingMode,
    settings.framingSegments,
    settings.headroomPct,
    settings.lowConfidenceFallback,
    settings.offsetY,
    settings.speakerHoldSec,
    settings.topFocusX,
    sourceUrl,
    startSec,
  ]);

  const handleCancelAutoReframe = useCallback(() => {
    reframeAbortRef.current?.abort();
    reframeAbortRef.current = null;
    setIsAutoReframing(false);
    setAutoReframeStatus('Auto-reframe canceled.');
  }, []);

  const handleUndoAutoReframe = useCallback(() => {
    if (!prevSegmentsBackup || prevSegmentsBackup.length === 0) return;
    setSettings((prev) => ({
      ...prev,
      framingMode: prevSegmentsBackup[0].mode,
      focusX: prevSegmentsBackup[0].focusX,
      topFocusX: prevSegmentsBackup[0].topFocusX ?? prev.topFocusX,
      bottomFocusX: prevSegmentsBackup[0].bottomFocusX ?? prev.bottomFocusX,
      offsetY: prevSegmentsBackup[0].offsetY ?? prev.offsetY,
      framingSegments: prevSegmentsBackup,
    }));
    setSelectedSegmentId(prevSegmentsBackup[0].id);
    setPrevSegmentsBackup(null);
    setDetectedFaces([]);
    setAutoReframeStatus('Restored previous framing cuts.');
  }, [prevSegmentsBackup]);

  // Caption handlers
  const handleAutoTranscribe = async () => {
    transcribeAbortRef.current?.abort();
    const controller = new AbortController();
    transcribeAbortRef.current = controller;
    transcribeCanceledRef.current = false;
    setCaptionError(null);
    setSubtitleNotice(null);
    setTranscribeElapsedSec(0);
    setTranscribePhase('extracting');

    const ranges = splitRangeIntoTranscribeChunks(startSec, endSec, 90);
    setTranscribeStatusText(
      ranges.length > 1
        ? `Preparing audio (${ranges.length} chunks)...`
        : 'Preparing compressed audio...'
    );

    try {
      const initialBlobs = onExtractAudioChunks
        ? await onExtractAudioChunks(sourceFile, ranges, {
            onChunkExtracted: (idx, total) => {
              if (!transcribeCanceledRef.current) {
                setTranscribeStatusText(
                  total > 1
                    ? idx + 1 < total
                      ? `Prepared audio (${idx + 1}/${total} chunks)...`
                      : `Prepared ${total}/${total} chunks`
                    : 'Audio ready — uploading...'
                );
              }
            },
          })
        : [await onExtractAudioWav(sourceFile, startSec, endSec)];

      if (transcribeCanceledRef.current || controller.signal.aborted) return;

      setTranscribePhase('transcribing');
      setTranscribeStatusText(
        ranges.length > 1
          ? `Transcribing (2 parallel · 0/${ranges.length})...`
          : 'Transcribing clip...'
      );

      const res = await transcribeClipChunks({
        ranges,
        initialBlobs,
        clipStartSec: startSec,
        clipDurationSec: clipDur,
        customApiKey: geminiApiKey,
        signal: controller.signal,
        concurrency: 2,
        extractSingleRange: (rs, re) => onExtractAudioWav(sourceFile, rs, re),
        onProgress: (label) => {
          if (!transcribeCanceledRef.current) {
            setTranscribeStatusText(label);
          }
        },
        onPartialCaptions: (partial, info) => {
          if (transcribeCanceledRef.current || controller.signal.aborted) return;
          if (partial.length > 0) {
            const styledPartial = partial.map((c) => ({
              ...c,
              position: captionStyle.yPosition,
            }));
            setCaptions(styledPartial);
            setActiveCaptionId((prev) => prev ?? styledPartial[0]?.id ?? null);
          }
          if (info.totalChunks > 1 && info.completedChunks < info.totalChunks) {
            setTranscribeStatusText(
              `Transcribed ${info.completedChunks}/${info.totalChunks} chunks...`
            );
          }
        },
      });

      if (transcribeCanceledRef.current || controller.signal.aborted) return;
      const styledCaptions = res.captions.map((c) => ({
        ...c,
        position: captionStyle.yPosition,
      }));
      setCaptions(styledCaptions);
      if (styledCaptions[0]?.text.trim()) {
        onSaveRecentCaption(styledCaptions[0].text);
        setActiveCaptionId(styledCaptions[0].id);
      }
      if (styledCaptions.length > 0) {
        setBurnCaptions(true);
        setSubtitleNotice(`Transcribed ${styledCaptions.length} caption line(s).`);
      }
    } catch (err) {
      if (
        transcribeCanceledRef.current ||
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        setCaptionError('Transcription canceled.');
      } else {
        setCaptionError(err instanceof Error ? err.message : 'Transcription failed.');
      }
    } finally {
      if (transcribeAbortRef.current === controller) {
        transcribeAbortRef.current = null;
      }
      setTranscribePhase(null);
      setTranscribeStatusText('');
    }
  };

  const handleImportSubtitleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setCaptionError(null);
    setSubtitleNotice(null);

    try {
      const content = await file.text();
      const parsed = parseSrtOrVtt(content, startSec, endSec, captionStyle.yPosition);
      if (parsed.length === 0) {
        setCaptionError(
          `No overlapping subtitle cues found in "${file.name}" for ${formatTimecode(startSec)} – ${formatTimecode(endSec)}.`
        );
        return;
      }
      setCaptions(parsed);
      setBurnCaptions(true);
      setActiveCaptionId(parsed[0].id);
      setSubtitleNotice(`Loaded ${parsed.length} caption line(s) from ${file.name}.`);
      if (parsed[0]?.text.trim()) {
        onSaveRecentCaption(parsed[0].text);
      }
    } catch (err) {
      setCaptionError(
        err instanceof Error ? `Could not read subtitle file: ${err.message}` : 'Could not read subtitle file.'
      );
    }
  };

  const handleCancelTranscribe = () => {
    transcribeCanceledRef.current = true;
    transcribeAbortRef.current?.abort();
    transcribeAbortRef.current = null;
    onCancelAudioExtraction();
    setTranscribePhase(null);
    setTranscribeStatusText('');
    setCaptionError('Transcription canceled.');
  };

  const handleAddCaptionLine = (initialText = '') => {
    const lineStart = roundSeconds(clamp(clipOffset, 0, Math.max(0, clipDur - 0.5)));
    const lineEnd = roundSeconds(Math.min(clipDur, lineStart + 2.5));
    const newLine: CaptionLine = {
      id: `cap-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      startSec: lineStart,
      endSec: Math.max(lineStart + 0.5, lineEnd),
      text: initialText,
      position: captionStyle.yPosition,
    };
    setCaptions((prev) => [...prev, newLine]);
    setActiveCaptionId(newLine.id);
    return newLine.id;
  };

  const handleUpdateCaption = (id: string, patch: Partial<Omit<CaptionLine, 'id'>>) => {
    setCaptions((prev) =>
      prev.map((l) => {
        if (l.id !== id) return l;
        const next = { ...l, ...patch };
        // If text or line bounds changed without explicitly providing new words, regenerate weighted word timings when already present.
        if (
          l.words &&
          patch.words === undefined &&
          (patch.text !== undefined || patch.startSec !== undefined || patch.endSec !== undefined)
        ) {
          next.words = buildWeightedWordTimings(next);
        }
        return next;
      })
    );
  };

  const handleSyncAllWordTimings = () => {
    if (captions.length === 0) return;
    setCaptions((prev) =>
      prev.map((line) => ({
        ...line,
        words: buildWeightedWordTimings(line),
      }))
    );
    setSubtitleNotice(
      `Synced word-level timings across ${captions.length} line(s) for Karaoke / Highlight Word.`
    );
    setCaptionError(null);
  };

  const handleNudgeWordTiming = (
    lineId: string,
    wordIdx: number,
    deltaSec: number
  ) => {
    setCaptions((prev) =>
      prev.map((line) => {
        if (line.id !== lineId) return line;
        const words = ensureCaptionWords(line).map((w) => ({ ...w }));
        const target = words[wordIdx];
        if (!target) return line;
        const minStart = wordIdx === 0 ? line.startSec : words[wordIdx - 1].startSec + 0.05;
        const maxStart = Math.max(minStart, target.endSec - 0.05);
        const nextStart = roundSeconds(clamp(target.startSec + deltaSec, minStart, maxStart));
        target.startSec = nextStart;
        if (wordIdx > 0) {
          words[wordIdx - 1].endSec = nextStart;
        }
        return { ...line, words };
      })
    );
  };

  const handleDeleteCaption = (id: string) => {
    setCaptions((prev) => prev.filter((l) => l.id !== id));
    if (activeCaptionId === id) setActiveCaptionId(null);
    if (expandedWordsCaptionId === id) setExpandedWordsCaptionId(null);
  };

  // Emoji search & pagination
  const filteredEmojis = useMemo(() => {
    const q = emojiSearch.trim().toLowerCase();
    if (q) {
      return ALL_EMOJIS.filter(
        (item) => item.keywords.includes(q) || item.char === q
      );
    }
    return EMOJI_CATEGORIES.find((c) => c.id === emojiCategory)?.emojis ?? [];
  }, [emojiCategory, emojiSearch]);

  const totalEmojiPages = Math.max(1, Math.ceil(filteredEmojis.length / EMOJIS_PER_PAGE));
  const safeEmojiPage = Math.min(emojiPage, totalEmojiPages - 1);
  const pagedEmojis = useMemo(
    () =>
      filteredEmojis.slice(
        safeEmojiPage * EMOJIS_PER_PAGE,
        (safeEmojiPage + 1) * EMOJIS_PER_PAGE
      ),
    [filteredEmojis, safeEmojiPage]
  );

  const handleInsertEmoji = (char: string) => {
    const target =
      captions.find((c) => c.id === activeCaptionId) ?? captions[captions.length - 1] ?? null;
    if (target) {
      const sep = target.text.length > 0 && !target.text.endsWith(' ') ? ' ' : '';
      handleUpdateCaption(target.id, { text: `${target.text}${sep}${char}` });
      setEmojiToast(`Added ${char} to caption`);
    } else {
      handleAddCaptionLine(char);
      setEmojiToast(`Created caption line with ${char}`);
    }
    window.setTimeout(() => setEmojiToast(null), 1600);
  };

  // Insertions handlers (Images & Extra Video Clips)
  const handleAddImage = (file: File) => {
    const imageUrl = URL.createObjectURL(file);
    const defaultDur = Math.min(2, clipDur);
    const defaultStart = roundSeconds(clamp(clipOffset, 0, Math.max(0, clipDur - 0.1)));
    const item: SequenceImageItem = {
      id: `ins-img-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      kind: 'image',
      label: file.name,
      file,
      imageUrl,
      durationSec: defaultDur >= 0.5 ? defaultDur : 2,
      fitMode: 'letterbox',
      insertAtSec: defaultStart,
      showCaptionsDuring: false,
    };
    setInsertions((prev) => [...prev, item]);
  };

  const handleAddExtraVideo = async (file: File) => {
    const url = URL.createObjectURL(file);
    const tempId = `ins-vid-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const defaultStart = roundSeconds(clamp(clipOffset, 0, Math.max(0, clipDur - 0.1)));
    const placeholder: SequenceVideoItem = {
      id: tempId,
      kind: 'video',
      slotId: 'slot-2',
      label: file.name,
      file,
      sourceUrl: url,
      sourceDuration: 0,
      startSec: 0,
      endSec: 5,
      focusX: 50,
      mode: settings.aspectRatio === 'original' ? 'crop' : settings.framingMode,
      insertAtSec: defaultStart,
      showCaptionsDuring: false,
    };
    setInsertions((prev) => [...prev, placeholder]);
    const meta = await probeVideoMeta(url);
    if (meta.duration > 0) {
      setInsertions((prev) =>
        prev.map((it) =>
          it.id === tempId && it.kind === 'video'
            ? { ...it, sourceDuration: meta.duration, endSec: meta.duration }
            : it
        )
      );
    }
  };

  const handleMoveInsertion = (idx: number, dir: -1 | 1) => {
    setInsertions((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const handleRemoveInsertion = (id: string) => {
    setInsertions((prev) => prev.filter((it) => it.id !== id));
  };

  const handleExportNow = async () => {
    const updated = buildUpdatedClip();
    const exportedSig = computeClipRenderSignature(updated);
    const targetRev =
      isExportOutdated
        ? Math.max(currentRenderRevision, (lastExportRevision ?? 0) + 1)
        : currentRenderRevision;
    const toExport: GeneratedClip = {
      ...updated,
      renderRevision: targetRev,
    };
    const res = await onExportClip(toExport);
    if (res) {
      const exportedRev = res.renderRevision ?? targetRev;
      setExportResult(res);
      setLastExportSignature(exportedSig);
      setLastExportRevision(exportedRev);
      setExportedInSession(true);
    }
  };

  const isLetterboxPreview =
    settings.aspectRatio !== 'original' && evaluatedFraming.framingMode === 'letterbox';
  const isBlurFitPreview =
    settings.aspectRatio !== 'original' && evaluatedFraming.framingMode === 'blur-fit';
  const isSplitPreview =
    settings.aspectRatio !== 'original' && evaluatedFraming.framingMode === 'split';
  const useTargetCanvasPreview = isLetterboxPreview || isBlurFitPreview || isSplitPreview;
  const targetRatioNum =
    ASPECT_RATIO_OPTIONS.find((o) => o.value === settings.aspectRatio)?.ratio ?? null;
  const targetAspectCss =
    settings.aspectRatio === '9:16'
      ? '9 / 16'
      : settings.aspectRatio === '4:5'
        ? '4 / 5'
        : settings.aspectRatio === '1:1'
          ? '1 / 1'
          : undefined;

  // Compute clamped vertical frame geometry inside target portrait canvas for letterbox/blur-fit offsetY
  const shiftedFrameStyle = useMemo<React.CSSProperties | undefined>(() => {
    if ((!isLetterboxPreview && !isBlurFitPreview) || !targetRatioNum || sourceWidth <= 0 || sourceHeight <= 0) {
      return undefined;
    }
    const srcRatio = sourceWidth / sourceHeight;
    if (srcRatio <= targetRatioNum + 0.01) {
      return { inset: 0 };
    }
    const videoHeightPct = (targetRatioNum / srcRatio) * 100;
    const slackPct = Math.max(0, 100 - videoHeightPct);
    const normOffset = clamp(evaluatedFraming.offsetY / 100, -1, 1);
    const topPct = Math.max(0, Math.min(slackPct, (slackPct / 2) * (1 + normOffset)));
    return {
      top: `${topPct}%`,
      height: `${videoHeightPct}%`,
      left: 0,
      right: 0,
    };
  }, [evaluatedFraming.offsetY, isBlurFitPreview, isLetterboxPreview, sourceHeight, sourceWidth, targetRatioNum]);

  const activeModeBadgeText = useMemo(() => {
    if (settings.aspectRatio === 'original') {
      return 'Original Aspect';
    }
    const modeLabel =
      evaluatedFraming.framingMode === 'letterbox'
        ? 'Fit (Black Bars)'
        : evaluatedFraming.framingMode === 'blur-fit'
          ? evaluatedFraming.cinemaVignette
            ? 'Cinema Blur-Fit'
            : 'Blur-Fit'
          : evaluatedFraming.framingMode === 'split'
            ? `Editorial Split ${evaluatedFraming.topFocusX}%/${evaluatedFraming.bottomFocusX}%`
            : `Smart Focus ${evaluatedFraming.focusX}%`;
    const yTag =
      (evaluatedFraming.framingMode === 'letterbox' || evaluatedFraming.framingMode === 'blur-fit') &&
      evaluatedFraming.offsetY !== 0
        ? ` · Y ${evaluatedFraming.offsetY > 0 ? `+${evaluatedFraming.offsetY}` : evaluatedFraming.offsetY}%`
        : '';
    const zoomTag =
      evaluatedFraming.framingMode === 'crop' && evaluatedFraming.effectiveZoom > 1.01
        ? ` · ${evaluatedFraming.effectiveZoom.toFixed(2)}×`
        : '';
    return `${settings.aspectRatio} ${modeLabel}${yTag}${zoomTag}`;
  }, [evaluatedFraming, settings.aspectRatio]);

  const captionBadge = captions.filter((c) => c.text.trim()).length;

  const TABS: { id: EditorTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'framing', label: 'Framing', icon: <Scissors className="w-3.5 h-3.5" /> },
    {
      id: 'captions',
      label: 'Captions',
      icon: <MessageSquareText className="w-3.5 h-3.5" />,
      badge: captionBadge > 0 ? captionBadge : undefined,
    },
    { id: 'style', label: 'Style', icon: <Sparkles className="w-3.5 h-3.5" /> },
    {
      id: 'insertions',
      label: 'Cutaways',
      icon: <Layers className="w-3.5 h-3.5" />,
      badge: insertions.length > 0 ? insertions.length : undefined,
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`Edit clip ${title}`}
    >
      <div className="bg-white border border-slate-200 rounded-xl shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Sticky Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0 flex-1 flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              aria-label="Clip title"
              className="text-sm font-semibold text-slate-900 bg-transparent border border-transparent hover:border-slate-300 focus:border-blue-600 focus:bg-white rounded px-2 py-1 min-w-[180px] max-w-md focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
            <span className="text-xs font-mono text-slate-500 tabular-nums whitespace-nowrap">
              {clip.captionsAreAssembled
                ? `Merged sequence (${clipDur.toFixed(1)}s)`
                : cutawayTotalDur > 0
                  ? `${formatTimecode(startSec)} – ${formatTimecode(endSec)} (${clipDur.toFixed(1)}s + ${cutawayTotalDur.toFixed(1)}s cutaways = ${assembledTotalDur.toFixed(1)}s)`
                  : `${formatTimecode(startSec)} – ${formatTimecode(endSec)} (${clipDur.toFixed(1)}s)`}
            </span>
            {(() => {
              const origin = getClipOriginBadge({
                ...clip,
                exportResult,
                renderedRevision: lastExportRevision ?? clip.renderedRevision,
              });
              const toneCls =
                origin.tone === 'worker'
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : origin.tone === 'local'
                    ? 'bg-blue-50 text-blue-800 border-blue-200'
                    : origin.tone === 'stale'
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : 'bg-slate-100 text-slate-700 border-slate-200';
              return (
                <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold whitespace-nowrap ${toneCls}`}>
                  {origin.label}
                </span>
              );
            })()}
            {isTranscribing && (
              <span className="inline-flex items-center gap-1.5 px-2.5 h-6 rounded-full bg-blue-50 border border-blue-200 text-[11px] font-medium text-blue-700 whitespace-nowrap">
                <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                <span className="max-w-[200px] truncate">
                  {transcribeStatusText || 'Transcribing...'}
                </span>
                <button
                  type="button"
                  onClick={handleCancelTranscribe}
                  aria-label="Cancel transcription"
                  className="ml-0.5 text-blue-500 hover:text-blue-900"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close clip editor"
            className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Preview Area */}
          <div className="space-y-2">
            {/* Clean framing status row OUTSIDE the video/safe-zone overlay so badges never overlap captions */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center px-2 py-0.5 rounded bg-slate-900 text-white font-mono text-[11px] font-medium tabular-nums whitespace-nowrap">
                  {activeModeBadgeText}
                </span>
                {evaluatedFraming.splitAutoDowngraded && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-medium whitespace-nowrap">
                    1 speaker detected · Using Smart Focus
                  </span>
                )}
                {introAnalysis?.hasBadIntro && (
                  <button
                    type="button"
                    onClick={() => applyIntroTrim(introAnalysis.suggestedStartSec)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 text-[11px] font-semibold whitespace-nowrap transition-colors"
                    title={introAnalysis.reason}
                  >
                    <span>{introAnalysis.reason}</span>
                    <span className="underline">Trim</span>
                  </button>
                )}
                {!introAnalysis?.hasBadIntro && introTrimNotice && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-medium whitespace-nowrap">
                    {introTrimNotice}
                  </span>
                )}
                {settings.stripSourceBars && settings.sourceCropRect && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-200 font-mono text-[11px] tabular-nums whitespace-nowrap">
                    Bars stripped ({settings.sourceCropRect.width}×{settings.sourceCropRect.height})
                  </span>
                )}
                {activeTimedImageCutaway && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-medium whitespace-nowrap">
                    Cutaway active: {activeTimedImageCutaway.label}
                  </span>
                )}
              </div>
              <span className="text-[11px] text-slate-500 font-mono tabular-nums whitespace-nowrap">
                Draft preview · {previewCanvasDims.width}×{previewCanvasDims.height}
              </span>
            </div>

            <div className="bg-zinc-950 rounded-lg overflow-hidden aspect-video max-h-[340px] w-full flex items-center justify-center mx-auto">
              <div
                className={`relative overflow-hidden ${
                  useTargetCanvasPreview
                    ? 'h-full max-w-full bg-black'
                    : sourceWidth / Math.max(1, sourceHeight) >= 16 / 9
                      ? 'w-full max-h-full'
                      : 'h-full max-w-full'
                }`}
                style={
                  useTargetCanvasPreview && targetAspectCss
                    ? { aspectRatio: targetAspectCss }
                    : sourceWidth > 0 && sourceHeight > 0
                      ? { aspectRatio: `${sourceWidth} / ${sourceHeight}` }
                      : undefined
                }
              >
                {isBlurFitPreview && (
                  <video
                    src={sourceUrl}
                    muted
                    playsInline
                    preload="metadata"
                    aria-hidden="true"
                    className="absolute inset-0 w-full h-full object-cover blur-md scale-110 opacity-55 pointer-events-none"
                  />
                )}

                <video
                  ref={videoRef}
                  src={sourceUrl}
                  playsInline
                  preload="metadata"
                  style={
                    shiftedFrameStyle
                      ? { position: 'absolute', ...shiftedFrameStyle }
                      : undefined
                  }
                  className={`${
                    shiftedFrameStyle ? 'w-full object-contain' : 'w-full h-full block object-contain'
                  } ${isSplitPreview ? 'opacity-0 pointer-events-none' : ''}`}
                />

                {activeTimedImageCutaway && (
                  <img
                    src={activeTimedImageCutaway.imageUrl}
                    alt={activeTimedImageCutaway.label}
                    className={`absolute inset-0 w-full h-full pointer-events-none z-[14] ${
                      activeTimedImageCutaway.fitMode === 'crop'
                        ? 'object-cover'
                        : 'object-contain bg-black'
                    }`}
                  />
                )}

                {sourceWidth > 0 && sourceHeight > 0 && isSplitPreview && (
                  <div className="absolute inset-0">
                    <SplitScreenPreview
                      videoRef={videoRef}
                      videoWidth={sourceWidth}
                      videoHeight={sourceHeight}
                      aspectRatio={settings.aspectRatio}
                      topFocusX={evaluatedFraming.topFocusX}
                      bottomFocusX={evaluatedFraming.bottomFocusX}
                      topZoom={evaluatedFraming.topZoom}
                      bottomZoom={evaluatedFraming.bottomZoom}
                      topOffsetY={evaluatedFraming.topOffsetY}
                      bottomOffsetY={evaluatedFraming.bottomOffsetY}
                      splitDivider={evaluatedFraming.splitDivider}
                      splitGapPx={evaluatedFraming.splitGapPx}
                      currentTime={currentTime}
                      safeZoneOverlay={safeZoneOverlay}
                      stripSourceBars={settings.stripSourceBars}
                      sourceCropRect={settings.sourceCropRect}
                      isDynamic={evaluatedFraming.isDynamic}
                      showModeBadge={false}
                      onSelectHalfFocusX={(half, x) => {
                        const segId =
                          selectedSegmentId ??
                          evaluatedFraming.activeSegmentId ??
                          settings.framingSegments[0]?.id;
                        if (segId) handleUpdateSegmentSplitFocusX(segId, half, x);
                      }}
                      onSelectHalfOffsetY={(half, y) => {
                        const segId =
                          selectedSegmentId ??
                          evaluatedFraming.activeSegmentId ??
                          settings.framingSegments[0]?.id;
                        if (segId) handleUpdateSegmentSplitOffsetY(segId, half, y);
                      }}
                    />
                  </div>
                )}
                {sourceWidth > 0 && sourceHeight > 0 && !isSplitPreview && (
                  <VideoCropOverlay
                    videoWidth={sourceWidth}
                    videoHeight={sourceHeight}
                    aspectRatio={settings.aspectRatio}
                    framingMode={evaluatedFraming.framingMode}
                    cropPositionPct={evaluatedFraming.cropPositionPct}
                    focusX={evaluatedFraming.focusX}
                    offsetY={evaluatedFraming.offsetY}
                    zoom={evaluatedFraming.effectiveZoom}
                    punchInZoom={evaluatedFraming.punchInZoom}
                    cinemaVignette={evaluatedFraming.cinemaVignette}
                    headroomPct={clampHeadroomPct(settings.headroomPct)}
                    confidence={evaluatedFraming.confidence}
                    detectedFaces={detectedFaces}
                    safeZoneOverlay={safeZoneOverlay}
                    stripSourceBars={settings.stripSourceBars}
                    sourceCropRect={settings.sourceCropRect}
                    isDynamic={evaluatedFraming.isDynamic}
                    showModeBadge={false}
                    onSelectFocusX={handlePreviewFocusXSelect}
                    onSelectOffsetY={handlePreviewOffsetYSelect}
                  />
                )}

                {activeCaptionSegment && (() => {
                  const displayText = applyCaptionCase(
                    activeCaptionSegment.text,
                    captionStyle.textCase
                  );
                  const words = displayText.split(/\s+/).filter(Boolean);
                  const centerRatio = computeCaptionCenterRatio(
                    activeCaptionSegment.position || captionStyle.yPosition,
                    previewCanvasDims.width,
                    previewCanvasDims.height,
                    sourceWidth,
                    sourceHeight,
                    evaluatedFraming.offsetY
                  );
                  const safeCaptionTopPct = clamp(
                    Math.round(centerRatio * 100),
                    safeZoneOverlay !== 'off' ? 18 : 14,
                    safeZoneOverlay !== 'off' ? 72 : 84
                  );
                  const previewFontPx = Math.max(
                    10,
                    Math.min(20, Math.round(13 * captionStyle.fontSizeScale))
                  );
                  const usePill = Boolean(captionStyle.pillBackdrop || captionStyle.preset === 'clean-box');
                  const presetClass =
                    usePill && captionStyle.preset !== 'lower-third'
                      ? 'px-2.5 py-1 rounded-md bg-slate-950/82 border border-white/15 backdrop-blur-sm text-white'
                      : captionStyle.preset === 'lower-third'
                        ? `px-3 py-1 rounded bg-slate-900/90 border-l-4 border-blue-500 text-white ${usePill ? 'ring-1 ring-white/15' : ''}`
                        : 'px-1.5 py-0.5 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)]';
                  const speakerLineIdx = captionStyle.speakerColorCoding
                    ? captions.findIndex((c) => c.text.trim() === activeCaptionSegment.text.trim())
                    : -1;
                  const speakerColor =
                    captionStyle.speakerColorCoding && speakerLineIdx >= 0
                      ? SPEAKER_ACCENT_HEX[(captions[speakerLineIdx]?.speakerId ?? speakerLineIdx) % SPEAKER_ACCENT_HEX.length]
                      : undefined;
                  const lutCss = resolveLutCssFilter(settings.lutPreset);
                  void lutCss;
                  const emphasize =
                    Boolean(captionStyle.wordEmphasis) ||
                    captionStyle.preset === 'karaoke' ||
                    captionStyle.preset === 'highlight-word';
                  return (
                    <div
                      className="absolute inset-x-0 pointer-events-none flex justify-center z-30 -translate-y-1/2 px-3"
                      style={{ top: `${safeCaptionTopPct}%` }}
                    >
                      <div
                        className={`max-w-[86%] text-center font-bold leading-tight text-balance ${presetClass}`}
                        style={{
                          fontSize: `${previewFontPx}px`,
                          fontFamily: resolveCaptionFontStack(captionStyle.fontFamily),
                          ...(speakerColor ? { borderBottom: `2px solid ${speakerColor}` } : {}),
                        }}
                      >
                        {emphasize ? (
                          words.map((w, idx) => {
                            const isCur = idx === activeCaptionSegment.highlightWordIdx;
                            const isRevealed =
                              activeCaptionSegment.revealCount === undefined ||
                              idx < activeCaptionSegment.revealCount;
                            const isStrong =
                              Boolean(captionStyle.wordEmphasis) &&
                              (w.length >= 7 || /\d/.test(w) || /[!?]$/.test(w));
                            if (captionStyle.preset === 'highlight-word' && isCur) {
                              return (
                                <span
                                  key={`${w}-${idx}`}
                                  className="inline-block bg-blue-600 text-white px-1 rounded mx-0.5"
                                >
                                  {w}
                                </span>
                              );
                            }
                            return (
                              <span
                                key={`${w}-${idx}`}
                                style={isStrong ? { color: speakerColor ?? '#fde047' } : undefined}
                                className={`mx-0.5 ${isStrong ? 'font-extrabold underline decoration-amber-400/60 underline-offset-2' : ''} ${
                                  captionStyle.preset === 'karaoke'
                                    ? isCur
                                      ? 'text-yellow-300'
                                      : isRevealed
                                        ? 'text-white'
                                        : 'text-white/50'
                                    : 'text-white'
                                }`}
                              >
                                {w}
                              </span>
                            );
                          })
                        ) : (
                          displayText
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>

            {/* Compact clip transport + trim adjuster */}
            <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
              <div className="flex items-center gap-2.5 flex-1 min-w-[200px]">
                <button
                  type="button"
                  onClick={togglePlay}
                  className="inline-flex items-center justify-center w-8 h-8 rounded-md bg-slate-900 text-white hover:bg-slate-800 shrink-0"
                  aria-label={isPlaying ? 'Pause clip preview' : 'Play clip preview'}
                >
                  {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                </button>
                <input
                  type="range"
                  min={startSec}
                  max={endSec}
                  step={0.1}
                  value={clamp(currentTime, startSec, endSec)}
                  onChange={(e) => seekPreview(Number(e.target.value))}
                  aria-label="Clip preview playhead"
                  className="flex-1 accent-blue-600 cursor-pointer"
                />
                <span className="text-xs font-mono text-slate-700 tabular-nums whitespace-nowrap">
                  {clipOffset.toFixed(1)}s / {clipDur.toFixed(1)}s
                </span>
              </div>

              <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
                <label className="inline-flex items-center gap-1 text-slate-600">
                  <span>In</span>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={Math.max(0, endSec - 0.5)}
                    value={startSec}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val)) {
                        const next = roundSeconds(clamp(val, 0, Math.max(0, endSec - 0.5)));
                        setDetectedFaces([]);
                        setStartSec(next);
                        setSettings((prev) => ({
                          ...prev,
                          framingSegments: fitSegmentsToTrimRange(
                            prev.framingSegments,
                            next,
                            endSec,
                            prev.focusX,
                            prev.framingMode
                          ),
                        }));
                      }
                    }}
                    className="w-16 h-7 px-1.5 rounded border border-slate-300 bg-white text-slate-900"
                  />
                </label>
                <label className="inline-flex items-center gap-1 text-slate-600">
                  <span>Out</span>
                  <input
                    type="number"
                    step="0.1"
                    min={startSec + 0.5}
                    max={sourceDuration || 3600}
                    value={endSec}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val)) {
                        const maxBound = sourceDuration > 0 ? sourceDuration : 3600;
                        const next = roundSeconds(clamp(val, startSec + 0.5, maxBound));
                        setDetectedFaces([]);
                        setEndSec(next);
                        setSettings((prev) => ({
                          ...prev,
                          framingSegments: fitSegmentsToTrimRange(
                            prev.framingSegments,
                            startSec,
                            next,
                            prev.focusX,
                            prev.framingMode
                          ),
                        }));
                      }
                    }}
                    className="w-16 h-7 px-1.5 rounded border border-slate-300 bg-white text-slate-900"
                  />
                </label>
                <button
                  type="button"
                  disabled={isScanningIntro || endSec - startSec < 1}
                  onClick={() => void handleTrimDeadIntro()}
                  title={
                    introAnalysis?.hasBadIntro
                      ? `${introAnalysis.reason} — click to trim opening frames`
                      : 'Scan first 2s for dark, flat, glitch, or static frames and trim them'
                  }
                  className={`inline-flex items-center gap-1 h-7 px-2 rounded border text-[11px] font-semibold font-sans whitespace-nowrap transition-colors disabled:opacity-50 ${
                    introAnalysis?.hasBadIntro
                      ? 'border-amber-400 bg-amber-100 text-amber-900 hover:bg-amber-200'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {isScanningIntro ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Scissors className="w-3 h-3" />
                  )}
                  <span>
                    {introAnalysis?.hasBadIntro
                      ? `Trim Intro (+${introAnalysis.trimmedSec.toFixed(1)}s)`
                      : 'Trim Intro'}
                  </span>
                </button>
              </div>
            </div>
          </div>

          {/* Lazy-Mounted Tabs Bar */}
          <div className="border-b border-slate-200 flex items-center gap-1 overflow-x-auto">
            {TABS.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'border-blue-600 text-blue-700'
                      : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  {tab.badge !== undefined && (
                    <span className="ml-0.5 px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[10px]">
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* LAZY TAB 1: FRAMING */}
          {activeTab === 'framing' && (
            <div className="space-y-4">
              <FramingSegmentsBar
                segments={settings.framingSegments}
                selectedSegmentId={selectedSegmentId}
                activeSegmentId={evaluatedFraming.activeSegmentId}
                aspectRatio={settings.aspectRatio}
                cueTransitionMode={settings.cueTransitionMode ?? 'step'}
                speakerHoldSec={settings.speakerHoldSec ?? DEFAULT_SPEAKER_HOLD_SEC}
                lowConfidenceFallback={settings.lowConfidenceFallback ?? 'hold'}
                currentTime={currentTime}
                trimStart={startSec}
                trimEnd={endSec}
                isAutoReframing={isAutoReframing}
                autoReframeProgress={autoReframeProgress}
                autoReframeStatus={autoReframeStatus}
                canUndoAutoReframe={Boolean(prevSegmentsBackup && prevSegmentsBackup.length > 0)}
                onAutoReframe={() => void handleAutoReframe()}
                onCancelAutoReframe={handleCancelAutoReframe}
                onUndoAutoReframe={handleUndoAutoReframe}
                onApplyBestPreset={handleApplyBestPreset}
                onCueTransitionModeChange={(cueTransitionMode: CueTransitionMode) =>
                  setSettings((prev) => ({ ...prev, cueTransitionMode }))
                }
                onSpeakerHoldSecChange={(sec: number) =>
                  setSettings((prev) => ({ ...prev, speakerHoldSec: clampSpeakerHoldSec(sec) }))
                }
                onLowConfidenceFallbackChange={(lowConfidenceFallback: LowConfidenceFallback) =>
                  setSettings((prev) => ({ ...prev, lowConfidenceFallback }))
                }
                onSelectSegment={handleSelectSegment}
                onSplitAtPlayhead={handleSplitAtPlayhead}
                onDeleteSegment={handleDeleteSegment}
                onResetSegments={handleResetSegments}
                onUpdateSegmentFocusX={handleUpdateSegmentFocusX}
                onUpdateSegmentSplitFocusX={handleUpdateSegmentSplitFocusX}
                onUpdateSegmentSplitZoom={handleUpdateSegmentSplitZoom}
                onUpdateSegmentSplitOffsetY={handleUpdateSegmentSplitOffsetY}
                onUpdateSegmentOffsetY={handleUpdateSegmentOffsetY}
                onUpdateSegmentEditorial={handleUpdateSegmentEditorial}
                onUpdateSegmentMode={handleUpdateSegmentMode}
              />

              <FramingControls
                aspectRatio={settings.aspectRatio}
                resolution={settings.resolution}
                segmentCount={settings.framingSegments.length}
                cueTransitionMode={settings.cueTransitionMode ?? 'step'}
                safeZoneOverlay={safeZoneOverlay}
                stripSourceBars={Boolean(settings.stripSourceBars)}
                isDetectingBars={isDetectingBars}
                sourceCropRect={settings.sourceCropRect}
                hasVideo
                onAspectRatioChange={(aspectRatio) =>
                  setSettings((prev) => ({ ...prev, aspectRatio }))
                }
                onCueTransitionModeChange={(cueTransitionMode: CueTransitionMode) =>
                  setSettings((prev) => ({ ...prev, cueTransitionMode }))
                }
                onSafeZoneOverlayChange={(nextPlatform) => {
                  setSafeZoneOverlay(nextPlatform);
                  setSettings((prev) => ({ ...prev, safeZonePreset: nextPlatform }));
                }}
                onToggleStripSourceBars={(enabled) => void handleToggleStripBars(enabled)}
              />
            </div>
          )}

          {/* LAZY TAB 2: CAPTIONS */}
          {activeTab === 'captions' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={burnCaptions}
                    onChange={(e) => setBurnCaptions(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  />
                  <span>Burn captions into exported video</span>
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  {isTranscribing ? (
                    <button
                      type="button"
                      onClick={handleCancelTranscribe}
                      className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-red-300 bg-white text-xs font-semibold text-red-700 hover:bg-red-50 transition-colors whitespace-nowrap"
                    >
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>
                        {transcribeStatusText
                          ? transcribeStatusText.replace(/\.\.\.$/, '')
                          : transcribePhase === 'extracting'
                            ? 'Compressing audio'
                            : 'Transcribing'}{' '}
                        ({transcribeElapsedSec}s) · Cancel
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleAutoTranscribe()}
                      className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800 transition-colors whitespace-nowrap"
                    >
                      <Mic className="w-3.5 h-3.5" />
                      <span>Auto-Transcribe Clip</span>
                    </button>
                  )}

                  <input
                    ref={subtitleInputRef}
                    type="file"
                    accept=".srt,.vtt,text/vtt,text/plain"
                    onChange={(e) => void handleImportSubtitleFile(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => subtitleInputRef.current?.click()}
                    title="Load an .srt or .vtt subtitle file for instant captions"
                    className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <FileUp className="w-3.5 h-3.5" />
                    <span>Load SRT/VTT</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleSyncAllWordTimings}
                    disabled={captions.length === 0}
                    title="Generate weighted word-level timestamps for every caption line"
                    className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45 whitespace-nowrap"
                  >
                    <span>Sync Word Timings</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleAddCaptionLine('')}
                    className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Line</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('emojis')}
                    className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Smile className="w-3.5 h-3.5" />
                    <span>Open Emoji Picker</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('style')}
                    className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Customize Look</span>
                  </button>
                </div>
              </div>

              {isTranscribing && (
                <div className="p-3 rounded-lg border border-blue-200 bg-blue-50 text-xs text-blue-800 flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span>
                      {transcribeStatusText ||
                        (transcribePhase === 'extracting'
                          ? 'Compressing audio to mono 16kHz (24–32 kbps)...'
                          : 'Transcribing spoken dialogue with Gemini...')}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={handleCancelTranscribe}
                    className="px-2.5 h-7 rounded border border-blue-300 bg-white text-[11px] font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap"
                  >
                    Cancel
                  </button>
                </div>
              )}

              {subtitleNotice && !captionError && (
                <div className="px-3 py-2 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-emerald-800 flex items-center justify-between gap-2">
                  <span>{subtitleNotice}</span>
                  <button
                    type="button"
                    onClick={() => setSubtitleNotice(null)}
                    aria-label="Dismiss notice"
                    className="text-emerald-600 hover:text-emerald-900"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {captionError && (
                <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-xs text-red-700 flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{captionError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCaptionError(null)}
                    aria-label="Dismiss error"
                    className="text-red-500 hover:text-red-800"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {captions.length > 0 ? (
                <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                  {captions.map((line) => {
                    const isActive = activeCaptionId === line.id;
                    const isWordsOpen = expandedWordsCaptionId === line.id;
                    const lineWords = isWordsOpen ? ensureCaptionWords(line) : [];
                    return (
                      <div
                        key={line.id}
                        onClick={() => setActiveCaptionId(line.id)}
                        className={`p-3 space-y-2 ${
                          isActive ? 'bg-blue-50/40' : 'bg-white'
                        }`}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                          <div className="flex items-center gap-1 font-mono text-xs shrink-0">
                            <input
                              type="number"
                              step="0.1"
                              min={0}
                              max={clipDur}
                              value={line.startSec}
                              onChange={(e) => {
                                const v = Number(e.target.value);
                                if (Number.isFinite(v)) {
                                  handleUpdateCaption(line.id, {
                                    startSec: Math.max(0, roundSeconds(v)),
                                  });
                                }
                              }}
                              className="w-14 h-8 px-1.5 rounded border border-slate-300 bg-white text-slate-900"
                            />
                            <span className="text-slate-400">–</span>
                            <input
                              type="number"
                              step="0.1"
                              min={0.1}
                              max={clipDur}
                              value={line.endSec}
                              onChange={(e) => {
                                const v = Number(e.target.value);
                                if (Number.isFinite(v)) {
                                  handleUpdateCaption(line.id, {
                                    endSec: Math.max(line.startSec + 0.1, roundSeconds(v)),
                                  });
                                }
                              }}
                              className="w-14 h-8 px-1.5 rounded border border-slate-300 bg-white text-slate-900"
                            />
                          </div>

                          <input
                            type="text"
                            value={line.text}
                            placeholder="Type caption text or insert emojis..."
                            onChange={(e) => handleUpdateCaption(line.id, { text: e.target.value })}
                            className="flex-1 min-w-0 h-8 px-2.5 rounded border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                          />

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={!line.text.trim()}
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedWordsCaptionId((cur) => (cur === line.id ? null : line.id));
                              }}
                              title="Inspect or nudge word-level timestamps"
                              className={`h-8 px-2 rounded border text-[11px] font-medium whitespace-nowrap transition-colors disabled:opacity-40 ${
                                isWordsOpen
                                  ? 'border-blue-600 bg-blue-50 text-blue-700'
                                  : line.words && line.words.length > 0
                                    ? 'border-emerald-300 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100'
                                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                              }`}
                            >
                              Words
                            </button>
                            <select
                              value={line.position}
                              onChange={(e) =>
                                handleUpdateCaption(line.id, {
                                  position: e.target.value as CaptionLine['position'],
                                })
                              }
                              className="h-8 px-2 rounded border border-slate-300 bg-white text-xs text-slate-700"
                            >
                              <option value="below-video">Below Video</option>
                              <option value="bottom">Bottom Safe</option>
                              <option value="top">Top</option>
                              <option value="center">Center</option>
                            </select>
                            <button
                              type="button"
                              disabled={!line.text.trim()}
                              onClick={() => onSaveRecentCaption(line.text)}
                              title="Save to Recently Used Captions"
                              className="h-8 px-2 rounded border border-slate-200 text-slate-500 hover:text-blue-700 hover:bg-blue-50 disabled:opacity-40"
                            >
                              <BookmarkPlus className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteCaption(line.id)}
                              aria-label="Delete caption line"
                              className="h-8 px-2 rounded border border-slate-200 text-slate-400 hover:text-red-600 hover:bg-red-50"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {isWordsOpen && lineWords.length > 0 && (
                          <div className="pt-2 border-t border-slate-200/80 flex flex-wrap gap-1.5">
                            {lineWords.map((w, idx) => (
                              <div
                                key={`${line.id}-w-${idx}`}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white text-[11px] font-mono tabular-nums"
                              >
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    seekPreview(startSec + w.startSec);
                                  }}
                                  title="Seek preview to this word"
                                  className="font-sans font-semibold text-slate-900 hover:text-blue-700"
                                >
                                  {w.word}
                                </button>
                                <span className="text-slate-400">{w.startSec.toFixed(2)}s</span>
                                {idx > 0 && (
                                  <span className="inline-flex items-center">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleNudgeWordTiming(line.id, idx, -0.05);
                                      }}
                                      aria-label={`Shift ${w.word} earlier`}
                                      className="px-0.5 text-slate-400 hover:text-slate-900"
                                    >
                                      -
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleNudgeWordTiming(line.id, idx, 0.05);
                                      }}
                                      aria-label={`Shift ${w.word} later`}
                                      className="px-0.5 text-slate-400 hover:text-slate-900"
                                    >
                                      +
                                    </button>
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="p-4 rounded-lg border border-dashed border-slate-300 bg-slate-50 text-xs text-slate-500">
                  No captions yet. Click <strong className="text-slate-700">Auto-Transcribe Clip</strong> to extract spoken dialogue from this clip, or add a line manually.
                </div>
              )}

              {recentCaptions.length > 0 && (
                <div className="pt-3 border-t border-slate-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                      <History className="w-3.5 h-3.5 text-slate-500" />
                      <span>Recently Used Captions</span>
                    </span>
                    <button
                      type="button"
                      onClick={onClearRecentCaptions}
                      className="text-[11px] font-medium text-slate-500 hover:text-red-600"
                    >
                      Clear list
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {recentCaptions.map((entry) => (
                      <div
                        key={entry.id}
                        className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 overflow-hidden max-w-full"
                      >
                        <button
                          type="button"
                          onClick={() => handleAddCaptionLine(entry.text)}
                          className="px-2.5 py-1 text-xs text-slate-700 hover:bg-blue-50 hover:text-blue-700 truncate max-w-[240px]"
                        >
                          {entry.text}
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveRecentCaption(entry.id)}
                          aria-label={`Remove ${entry.text}`}
                          className="px-1.5 py-1 border-l border-slate-200 text-slate-400 hover:text-red-600"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* LAZY TAB 3: STYLE (Caption look, Brand Kits, Color & Audio Polish, Keep override) */}
          {activeTab === 'style' && (
            <div className="space-y-4">
              {/* Brand Kits quick apply */}
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-slate-900">Brand Kits</h3>
                    <p className="text-[11px] text-slate-500">
                      Apply a saved look in one click, or protect this clip from bulk style changes.
                    </p>
                  </div>
                  <label
                    className="inline-flex items-center gap-2 h-8 px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 cursor-pointer select-none whitespace-nowrap"
                    title="Keep this clip unchanged when applying a style or Brand Kit to all clips"
                  >
                    <input
                      type="checkbox"
                      checked={hasStyleOverride}
                      onChange={(e) => setHasStyleOverride(e.target.checked)}
                      className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                    />
                    <span>Keep override</span>
                  </label>
                </div>
                <div className="flex flex-wrap gap-2">
                  {loadBrandKits().map((kit: BrandKit) => (
                    <button
                      key={kit.id}
                      type="button"
                      onClick={() => {
                        const next = applyBrandKitToClip(buildUpdatedClip(), kit, DEFAULT_CAPTION_STYLE);
                        setCaptionStyle(next.captionStyle ?? DEFAULT_CAPTION_STYLE);
                        setSettings(next.settings);
                      }}
                      className="h-8 px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-800 hover:border-blue-400 hover:text-blue-700 transition-colors whitespace-nowrap"
                    >
                      {kit.name}
                    </button>
                  ))}
                  {onApplyStyleToAll && (
                    <button
                      type="button"
                      onClick={() => {
                        const updated = buildUpdatedClip();
                        onSave(updated);
                        onApplyStyleToAll(updated, true);
                      }}
                      className="h-8 px-3 rounded-lg border border-blue-200 bg-blue-50 text-xs font-semibold text-blue-700 hover:bg-blue-100 whitespace-nowrap"
                    >
                      Apply Style to All
                    </button>
                  )}
                </div>
              </div>

              {/* Caption Style Presets & Typography */}
              <div className="p-4 rounded-xl border border-slate-200 bg-white space-y-4">
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-900">Caption Look</div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-1.5">
                    {CAPTION_PRESET_OPTIONS.map((opt) => {
                      const active = captionStyle.preset === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() =>
                            setCaptionStyle((prev) => ({ ...prev, preset: opt.id }))
                          }
                          title={opt.hint}
                          className={`h-8 px-2.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap truncate ${
                            active
                              ? 'border-slate-900 bg-slate-900 text-white'
                              : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-700">Display Mode</label>
                    <select
                      value={captionStyle.displayMode}
                      onChange={(e) =>
                        setCaptionStyle((prev) => ({
                          ...prev,
                          displayMode: e.target.value as CaptionDisplayMode,
                        }))
                      }
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                    >
                      <option value="line">Line by line</option>
                      <option value="chunked">Short phrases</option>
                      <option value="word-pop">Word by word</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-700">Text Case</label>
                    <div className="grid grid-cols-3 gap-0.5 p-0.5 rounded-lg bg-slate-100 border border-slate-200">
                      {(
                        [
                          { id: 'sentence', label: 'Sentence' },
                          { id: 'title', label: 'Title' },
                          { id: 'upper', label: 'UPPER' },
                        ] as { id: CaptionCaseMode; label: string }[]
                      ).map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() =>
                            setCaptionStyle((prev) => ({ ...prev, textCase: c.id }))
                          }
                          className={`h-8 rounded-md text-xs font-medium transition-colors ${
                            captionStyle.textCase === c.id
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {c.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-700">Position</label>
                    <select
                      value={captionStyle.yPosition}
                      onChange={(e) => {
                        const pos = e.target.value as CaptionYPosition;
                        setCaptionStyle((prev) => ({ ...prev, yPosition: pos }));
                        setCaptions((prev) => prev.map((l) => ({ ...l, position: pos })));
                      }}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                    >
                      <option value="top">Top</option>
                      <option value="below-video">Below video</option>
                      <option value="bottom">Bottom safe</option>
                      <option value="center">Center</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-700">Font</label>
                    <select
                      value={captionStyle.fontFamily ?? 'inter'}
                      onChange={(e) =>
                        setCaptionStyle((prev) => ({
                          ...prev,
                          fontFamily: e.target.value as CaptionFontFamily,
                        }))
                      }
                      aria-label="Caption font family"
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                    >
                      {CAPTION_FONT_FAMILY_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs font-medium text-slate-700">
                      <span>Size</span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {Math.round(captionStyle.fontSizeScale * 100)}%
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="flex items-center gap-0.5 shrink-0">
                        {CAPTION_FONT_SIZE_PRESETS.map((sz) => (
                          <button
                            key={sz.id}
                            type="button"
                            onClick={() =>
                              setCaptionStyle((prev) => ({
                                ...prev,
                                fontSizePreset: sz.id,
                                fontSizeScale: sz.scale,
                              }))
                            }
                            className={`h-8 px-1.5 rounded-md border text-[11px] font-medium transition-colors ${
                              Math.abs(captionStyle.fontSizeScale - sz.scale) < 0.04
                                ? 'border-slate-900 bg-slate-900 text-white'
                                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            {sz.label}
                          </button>
                        ))}
                      </div>
                      <input
                        type="range"
                        min={0.7}
                        max={1.4}
                        step={0.05}
                        value={captionStyle.fontSizeScale}
                        onChange={(e) =>
                          setCaptionStyle((prev) => ({
                            ...prev,
                            fontSizeScale: Number(e.target.value),
                          }))
                        }
                        aria-label="Caption font size scale"
                        className="flex-1 min-w-[50px] accent-blue-600"
                      />
                    </div>
                  </div>
                </div>

                {/* Polish & Pacing Options */}
                <div className="pt-3 border-t border-slate-100 space-y-3">
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-700">
                    <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={Boolean(captionStyle.pillBackdrop)}
                        onChange={(e) =>
                          setCaptionStyle((prev) => ({ ...prev, pillBackdrop: e.target.checked }))
                        }
                        className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
                      />
                      <span>Dark caption backdrop</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={Boolean(captionStyle.speakerColorCoding)}
                        onChange={(e) =>
                          setCaptionStyle((prev) => ({ ...prev, speakerColorCoding: e.target.checked }))
                        }
                        className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
                      />
                      <span>Color by speaker</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={Boolean(captionStyle.wordEmphasis)}
                        onChange={(e) =>
                          setCaptionStyle((prev) => ({ ...prev, wordEmphasis: e.target.checked }))
                        }
                        className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
                      />
                      <span>Highlight spoken word</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={Boolean(settings.loudnessNormalize)}
                        onChange={(e) =>
                          setSettings((prev) => ({ ...prev, loudnessNormalize: e.target.checked }))
                        }
                        className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
                      />
                      <span>Balance audio volume</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={Boolean(settings.beatSyncPunchIn)}
                        onChange={(e) =>
                          setSettings((prev) => ({
                            ...prev,
                            beatSyncPunchIn: e.target.checked,
                            punchInZoom: e.target.checked ? true : prev.punchInZoom,
                          }))
                        }
                        className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
                      />
                      <span>Subtle zoom punches</span>
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="text-xs font-medium text-slate-600">Color look</label>
                      <select
                        value={settings.lutPreset ?? 'none'}
                        onChange={(e) =>
                          setSettings((prev) => ({
                            ...prev,
                            lutPreset: e.target.value as GeneratedClip['settings']['lutPreset'],
                          }))
                        }
                        className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                      >
                        {LUT_PRESET_OPTIONS.map((lut) => (
                          <option key={lut.id} value={lut.id}>
                            {lut.label}
                          </option>
                        ))}
                      </select>

                      <label className="text-xs font-medium text-slate-600 ml-2">Export speed</label>
                      <select
                        value={settings.encoderPreference ?? 'auto'}
                        onChange={(e) =>
                          setSettings((prev) => ({
                            ...prev,
                            encoderPreference: e.target.value as GeneratedClip['settings']['encoderPreference'],
                          }))
                        }
                        className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                      >
                        <option value="auto">Automatic</option>
                        <option value="nvenc">Fast GPU (when available)</option>
                        <option value="libx264">Standard quality</option>
                      </select>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {(() => {
                        const hook = scoreClipHookWindow(buildUpdatedClip());
                        return (
                          <span
                            className="text-xs text-slate-600 tabular-nums"
                            title={`${hook.reason} (${hook.startOffsetSec.toFixed(1)}s–${hook.endOffsetSec.toFixed(1)}s)`}
                          >
                            Opening hook: <strong className="text-slate-900">{hook.label}</strong>
                          </span>
                        );
                      })()}
                      <button
                        type="button"
                        onClick={() => {
                          const { nextCaptions, removedFillers, tightenedGaps } =
                            trimFillersAndDeadGaps(captions);
                          if (removedFillers > 0 || tightenedGaps > 0) {
                            setCaptions(nextCaptions);
                          }
                        }}
                        className="h-8 px-3 rounded-lg border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                        title="Remove filler words like um/uh and tighten pauses"
                      >
                        Remove Fillers
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'emojis' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <button
                  type="button"
                  onClick={() => setActiveTab('captions')}
                  className="inline-flex items-center gap-1.5 px-3 h-9 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Back to Captions</span>
                </button>
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={emojiSearch}
                    onChange={(e) => {
                      setEmojiSearch(e.target.value);
                      setEmojiPage(0);
                    }}
                    placeholder="Search emojis (fire, laugh, heart, rocket...)"
                    aria-label="Search emojis"
                    className="w-full h-9 pl-8 pr-8 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  {emojiSearch && (
                    <button
                      type="button"
                      onClick={() => {
                        setEmojiSearch('');
                        setEmojiPage(0);
                      }}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                      aria-label="Clear search"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {emojiToast && (
                  <span className="text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md px-2.5 py-1 whitespace-nowrap">
                    {emojiToast}
                  </span>
                )}
              </div>

              {!emojiSearch && (
                <div className="flex items-center gap-1 overflow-x-auto pb-1">
                  {EMOJI_CATEGORIES.map((cat) => {
                    const isActive = emojiCategory === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => {
                          setEmojiCategory(cat.id);
                          setEmojiPage(0);
                        }}
                        className={`inline-flex items-center gap-1 px-2.5 h-8 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                          isActive
                            ? 'border-blue-600 bg-blue-50 text-blue-700'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <span aria-hidden="true">{cat.icon}</span>
                        <span>{cat.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {pagedEmojis.length > 0 ? (
                <div className="grid grid-cols-8 sm:grid-cols-10 md:grid-cols-12 gap-1.5 p-3 rounded-lg border border-slate-200 bg-slate-50/70">
                  {pagedEmojis.map((item) => (
                    <button
                      key={`${item.char}-${item.name}`}
                      type="button"
                      onClick={() => handleInsertEmoji(item.char)}
                      title={item.name}
                      className="h-9 rounded-md border border-transparent bg-white hover:border-blue-400 hover:bg-blue-50 text-xl flex items-center justify-center transition-colors"
                    >
                      {item.char}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="p-6 text-center rounded-lg border border-dashed border-slate-300 text-xs text-slate-500">
                  No emojis matched "{emojiSearch}".
                </div>
              )}

              <div className="flex items-center justify-between text-xs text-slate-500 tabular-nums">
                <span>
                  Showing {pagedEmojis.length} of {filteredEmojis.length} emojis · Click any emoji to insert into active caption
                </span>
                {totalEmojiPages > 1 && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={safeEmojiPage === 0}
                      onClick={() => setEmojiPage((p) => Math.max(0, p - 1))}
                      className="inline-flex items-center gap-0.5 h-7 px-2 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Prev</span>
                    </button>
                    <span className="font-mono px-1">
                      {safeEmojiPage + 1}/{totalEmojiPages}
                    </span>
                    <button
                      type="button"
                      disabled={safeEmojiPage >= totalEmojiPages - 1}
                      onClick={() => setEmojiPage((p) => Math.min(totalEmojiPages - 1, p + 1))}
                      className="inline-flex items-center gap-0.5 h-7 px-2 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                    >
                      <span>Next</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* LAZY TAB 4: INSERT IMAGES / CLIPS */}
          {activeTab === 'insertions' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    htmlFor={`editor-add-img-${clip.id}`}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-blue-600 bg-blue-50/70 text-xs font-semibold text-blue-700 hover:bg-blue-100/70 cursor-pointer whitespace-nowrap"
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>Insert Image Cutaway</span>
                    <input
                      id={`editor-add-img-${clip.id}`}
                      type="file"
                      accept="image/*"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleAddImage(f);
                        e.target.value = '';
                      }}
                      className="sr-only"
                    />
                  </label>

                  <label
                    htmlFor={`editor-add-vid-${clip.id}`}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                  >
                    <Film className="w-3.5 h-3.5" />
                    <span>Insert Video Clip</span>
                    <input
                      id={`editor-add-vid-${clip.id}`}
                      type="file"
                      accept="video/*"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleAddExtraVideo(f);
                        e.target.value = '';
                      }}
                      className="sr-only"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <select
                    value={insertionPlacement}
                    onChange={(e) => setInsertionPlacement(e.target.value as ClipInsertionPosition)}
                    aria-label="Fallback placement for unpositioned items"
                    title="Placement when an insertion has no Start timestamp"
                    className="h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-slate-700"
                  >
                    <option value="after">Unpositioned: After clip</option>
                    <option value="before">Unpositioned: Before clip</option>
                  </select>

                  {cutawayTotalDur > 0 && !clip.captionsAreAssembled && (
                    <span className="inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg bg-blue-50 border border-blue-200 text-blue-800 font-mono text-[11px] tabular-nums">
                      <Volume2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        Main pauses · {assembledTotalDur.toFixed(1)}s total
                      </span>
                    </span>
                  )}
                </div>
              </div>

              {insertions.length > 0 ? (
                <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                  {insertions.map((item, idx) => {
                    const isImg = item.kind === 'image';
                    return (
                      <div
                        key={item.id}
                        className="p-3 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="text-xs font-mono text-slate-400 w-5">{idx + 1}.</span>
                          {isImg ? (
                            <img
                              src={item.imageUrl}
                              alt={item.label}
                              className="w-10 h-10 rounded border border-slate-200 object-cover shrink-0"
                            />
                          ) : (
                            <div className="w-10 h-10 rounded border border-slate-200 bg-slate-100 flex items-center justify-center shrink-0">
                              <Film className="w-4 h-4 text-slate-500" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-900 truncate">
                              {item.label}
                            </div>
                            <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                              {isImg
                                ? `Image · ${item.durationSec.toFixed(1)}s · ${item.fitMode}`
                                : `Video · ${item.startSec.toFixed(1)}–${item.endSec.toFixed(1)}s (${Math.max(0, item.endSec - item.startSec).toFixed(1)}s)`}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {isImg ? (
                            <>
                              <label className="inline-flex items-center gap-1 text-xs text-slate-600" title="When to show this cutaway inside the clip">
                                <span>Start:</span>
                                <input
                                  type="number"
                                  step="0.5"
                                  min={0}
                                  max={Math.max(0, roundSeconds(clipDur - 0.5))}
                                  value={item.insertAtSec ?? 0}
                                  onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (Number.isFinite(v)) {
                                      setInsertions((prev) =>
                                        prev.map((it) =>
                                          it.id === item.id && it.kind === 'image'
                                            ? {
                                                ...it,
                                                insertAtSec: roundSeconds(
                                                  clamp(v, 0, Math.max(0, clipDur - 0.5))
                                                ),
                                              }
                                            : it
                                        )
                                      );
                                    }
                                  }}
                                  className="w-14 h-7 px-1.5 rounded border border-slate-300 bg-white font-mono text-xs"
                                />
                                <span>s</span>
                              </label>
                              <label className="inline-flex items-center gap-1 text-xs text-slate-600">
                                <span>Dur:</span>
                                <input
                                  type="number"
                                  step="0.5"
                                  min={0.5}
                                  max={Math.max(0.5, roundSeconds(clipDur))}
                                  value={item.durationSec}
                                  onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (Number.isFinite(v)) {
                                      setInsertions((prev) =>
                                        prev.map((it) =>
                                          it.id === item.id && it.kind === 'image'
                                            ? {
                                                ...it,
                                                durationSec: roundSeconds(
                                                  clamp(v, 0.5, Math.max(0.5, clipDur))
                                                ),
                                              }
                                            : it
                                        )
                                      );
                                    }
                                  }}
                                  className="w-14 h-7 px-1.5 rounded border border-slate-300 bg-white font-mono text-xs"
                                />
                                <span>s</span>
                              </label>
                              <select
                                value={item.fitMode}
                                onChange={(e) =>
                                  setInsertions((prev) =>
                                    prev.map((it) =>
                                      it.id === item.id && it.kind === 'image'
                                        ? {
                                            ...it,
                                            fitMode: e.target.value as SequenceImageItem['fitMode'],
                                          }
                                        : it
                                    )
                                  )
                                }
                                className="h-7 px-2 rounded border border-slate-300 bg-white text-xs"
                              >
                                <option value="letterbox">Fit (Black Bars)</option>
                                <option value="blur-fit">Blur-Fit</option>
                                <option value="crop">Crop</option>
                              </select>
                              <label
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 cursor-pointer select-none whitespace-nowrap"
                                title="By default, speaker captions pause while this image cutaway plays"
                              >
                                <input
                                  type="checkbox"
                                  checked={Boolean(item.showCaptionsDuring)}
                                  onChange={(e) =>
                                    setInsertions((prev) =>
                                      prev.map((it) =>
                                        it.id === item.id && it.kind === 'image'
                                          ? { ...it, showCaptionsDuring: e.target.checked }
                                          : it
                                      )
                                    )
                                  }
                                  className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                                />
                                <span>Keep captions</span>
                              </label>
                            </>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              {!clip.captionsAreAssembled && (
                                <label
                                  className="inline-flex items-center gap-1 text-slate-600"
                                  title="Pause the main clip at this timestamp and splice this video in"
                                >
                                  <span>At:</span>
                                  <input
                                    type="number"
                                    step="0.5"
                                    min={0}
                                    max={Math.max(0, roundSeconds(clipDur))}
                                    value={item.insertAtSec ?? ''}
                                    placeholder={insertionPlacement === 'before' ? 'Start' : 'End'}
                                    onChange={(e) => {
                                      const raw = e.target.value.trim();
                                      if (raw === '') {
                                        setInsertions((prev) =>
                                          prev.map((it) =>
                                            it.id === item.id && it.kind === 'video'
                                              ? { ...it, insertAtSec: null }
                                              : it
                                          )
                                        );
                                        return;
                                      }
                                      const v = Number(raw);
                                      if (Number.isFinite(v)) {
                                        setInsertions((prev) =>
                                          prev.map((it) =>
                                            it.id === item.id && it.kind === 'video'
                                              ? {
                                                  ...it,
                                                  insertAtSec: roundSeconds(clamp(v, 0, clipDur)),
                                                }
                                              : it
                                          )
                                        );
                                      }
                                    }}
                                    className="w-14 h-7 px-1.5 rounded border border-slate-300 bg-white font-mono text-xs"
                                  />
                                  <span>s</span>
                                </label>
                              )}
                              <div className="flex items-center gap-1 font-mono">
                                <input
                                  type="number"
                                  step="0.5"
                                  min={0}
                                  max={Math.max(0, item.endSec - 0.5)}
                                  value={item.startSec}
                                  onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (Number.isFinite(v)) {
                                      setInsertions((prev) =>
                                        prev.map((it) =>
                                          it.id === item.id && it.kind === 'video'
                                            ? { ...it, startSec: clamp(v, 0, Math.max(0, it.endSec - 0.5)) }
                                            : it
                                        )
                                      );
                                    }
                                  }}
                                  className="w-14 h-7 px-1.5 rounded border border-slate-300 bg-white"
                                />
                                <span>–</span>
                                <input
                                  type="number"
                                  step="0.5"
                                  min={item.startSec + 0.5}
                                  max={item.sourceDuration || 3600}
                                  value={item.endSec}
                                  onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (Number.isFinite(v)) {
                                      const maxB = item.sourceDuration && item.sourceDuration > 0 ? item.sourceDuration : 3600;
                                      setInsertions((prev) =>
                                        prev.map((it) =>
                                          it.id === item.id && it.kind === 'video'
                                            ? { ...it, endSec: clamp(v, it.startSec + 0.5, maxB) }
                                            : it
                                        )
                                      );
                                    }
                                  }}
                                  className="w-14 h-7 px-1.5 rounded border border-slate-300 bg-white"
                                />
                              </div>
                            </div>
                          )}

                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveInsertion(idx, -1)}
                            className="p-1.5 rounded border border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-35"
                            aria-label="Move insertion up"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === insertions.length - 1}
                            onClick={() => handleMoveInsertion(idx, 1)}
                            className="p-1.5 rounded border border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-35"
                            aria-label="Move insertion down"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveInsertion(item.id)}
                            className="p-1.5 rounded border border-slate-200 text-slate-400 hover:text-red-600 hover:bg-red-50"
                            aria-label="Remove insertion"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="p-4 rounded-lg border border-dashed border-slate-300 bg-slate-50 text-xs text-slate-500">
                  No images or extra video clips inserted into this clip yet. Add an image cutaway (default 2s) or extra video clip above — it will be merged cleanly only when you export this clip.
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sticky Footer — calm status + one clear primary action per clip state */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-slate-600 min-w-0 truncate tabular-nums">
            {isRendering ? (
              <span className="inline-flex items-center gap-2 text-blue-700 font-medium">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>{isCanceling ? 'Canceling export...' : `Rendering... ${renderProgress}%`}</span>
              </span>
            ) : isExportCurrent && exportResult ? (
              <span
                className="text-emerald-700 font-medium"
                title={`Revision rev-${activeExportRevision}`}
              >
                Ready to download · {formatBytes(exportResult.size)}
              </span>
            ) : isExportOutdated ? (
              <span className="text-amber-700 font-medium">
                Edits saved — Re-export to update
              </span>
            ) : (
              <span>Save edits anytime, then export when you&apos;re ready.</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                onSave(buildUpdatedClip());
                onClose();
              }}
              className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
            >
              Save Changes
            </button>

            <button
              type="button"
              onClick={() => {
                onQueueClip(buildUpdatedClip());
                onClose();
              }}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
            >
              <ListPlus className="w-3.5 h-3.5" />
              <span>{isExportOutdated ? 'Re-queue' : 'Add to Queue'}</span>
            </button>

            {isRendering ? (
              <button
                type="button"
                disabled={isCanceling}
                onClick={onCancelExport}
                className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg border border-red-300 bg-white text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
              >
                <X className="w-3.5 h-3.5" />
                <span>{isCanceling ? 'Canceling...' : 'Cancel'}</span>
              </button>
            ) : isExportCurrent && exportResult ? (
              <a
                key={`${clip.id}-rev-${activeExportRevision}`}
                href={appendRevisionCacheBuster(exportResult.url, activeExportRevision) ?? exportResult.url}
                download={exportResult.filename}
                title={`Download rev-${activeExportRevision}`}
                className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download MP4</span>
              </a>
            ) : (
              <button
                type="button"
                onClick={() => void handleExportNow()}
                className={`inline-flex items-center gap-1.5 h-9 px-4 rounded-lg text-xs font-semibold text-white whitespace-nowrap ${
                  isExportOutdated
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-slate-900 hover:bg-slate-800'
                }`}
              >
                <Scissors className="w-3.5 h-3.5" />
                <span>Export Video</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
