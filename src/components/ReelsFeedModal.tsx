import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Film,
  Image as ImageIcon,
  Layers,
  MessageSquareText,
  Pause,
  Pencil,
  Play,
  Shield,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  appendRevisionCacheBuster,
  computeClipRenderSignature,
  DEFAULT_CAPTION_STYLE,
  GeneratedClip,
  getClipOriginBadge,
  isClipRenderCurrent,
  SequenceImageItem,
  SPEAKER_ACCENT_HEX,
} from '../types/studio';
import { resolveLutCssFilter } from '../utils/brandKits';
import {
  applyCaptionCase,
  computeCaptionCenterRatio,
  expandCaptionDisplaySegments,
  resolveCaptionFontStack,
} from '../utils/captionCanvas';
import { normalizeCaptionsForClip } from '../utils/captionTiming';
import {
  evaluateFramingAtTime,
  resolveCanvasDimensions,
  SafeZonePlatform,
  splitFocusXToCropPositionPct,
} from '../utils/exportPresets';
import { computeClipAssembledDuration } from '../utils/sequenceBuilder';
import { clamp, formatBytes, formatTimecode } from '../utils/time';
import { SafeZoneOverlay } from './SafeZoneOverlay';

type StageFilter = 'all' | 'before' | 'ready';

interface ReelsFeedModalProps {
  clips: GeneratedClip[];
  sourceUrl: string | null;
  sourceWidth: number;
  sourceHeight: number;
  onClose: () => void;
  onEditClip: (clipId: string) => void;
  onQueueClip?: (clipId: string) => void;
}

interface ReelSlideProps {
  clip: GeneratedClip;
  index: number;
  total: number;
  isActive: boolean;
  shouldPreload: boolean;
  muted: boolean;
  showSafeZoneOverride: boolean;
  showSeamsOverlay: boolean;
  captionPill: boolean;
  sourceUrl: string | null;
  sourceWidth: number;
  sourceHeight: number;
  onToggleMute: () => void;
  onEditClip: (clipId: string) => void;
  onQueueClip?: (clipId: string) => void;
  registerSlideEl: (index: number, el: HTMLDivElement | null) => void;
}

function formatFramingSummary(
  clip: GeneratedClip,
  resolvedMode?: string,
  resolvedFocusX?: number,
  resolvedOffsetY?: number
): string {
  const s = clip.settings;
  if (s.aspectRatio === 'original') return 'Original';
  const seg = s.framingSegments[0];
  const mode = resolvedMode ?? seg?.mode ?? s.framingMode;
  const offsetY = resolvedOffsetY ?? seg?.offsetY ?? s.offsetY ?? 0;
  const focusX = resolvedFocusX ?? seg?.focusX ?? s.focusX;
  const modeLabel =
    mode === 'letterbox'
      ? 'Fit (Black Bars)'
      : mode === 'blur-fit'
        ? 'Blur-Fit'
        : mode === 'split'
          ? 'Split'
          : `Smart Focus ${Math.round(focusX)}%`;
  const yTag = offsetY !== 0 ? ` · Y ${offsetY > 0 ? `+${offsetY}` : offsetY}%` : '';
  const cutsTag = s.framingSegments.length > 1 ? ` · ${s.framingSegments.length} cuts` : '';
  return `${s.aspectRatio} ${modeLabel}${cutsTag}${yTag}`;
}

const ReelSlide = React.memo(function ReelSlide({
  clip,
  index,
  total,
  isActive,
  shouldPreload,
  muted,
  showSafeZoneOverride,
  showSeamsOverlay,
  captionPill,
  sourceUrl,
  sourceWidth,
  sourceHeight,
  onToggleMute,
  onEditClip,
  onQueueClip,
  registerSlideEl,
}: ReelSlideProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const bgVideoRef = useRef<HTMLVideoElement | null>(null);
  const lastTimeFlushRef = useRef(0);

  const rawRenderedUrl = clip.outputUrl ?? clip.exportResult?.url ?? null;
  const activeRevision = clip.renderedRevision ?? clip.renderRevision;
  const latestRenderedUrl = appendRevisionCacheBuster(rawRenderedUrl, activeRevision);
  const fallbackDraftUrl = clip.previewUrl ?? sourceUrl;
  const currentSignature = useMemo(() => computeClipRenderSignature(clip), [clip]);
  const isReady = Boolean(latestRenderedUrl);
  const hasRevisionMismatch = Boolean(
    typeof clip.renderRevision === 'number' &&
      (typeof clip.renderedRevision === 'number'
        ? clip.renderedRevision !== clip.renderRevision
        : clip.renderRevision > 1)
  );
  const hasStaleRender = Boolean(
    latestRenderedUrl &&
      (clip.isDirty === true ||
        hasRevisionMismatch ||
        (clip.renderedSignature && clip.renderedSignature !== currentSignature))
  );
  const canDownloadCurrent = Boolean(isReady && !hasStaleRender && isClipRenderCurrent(clip) && latestRenderedUrl);
  const hasSeparateDraft = Boolean(
    fallbackDraftUrl && fallbackDraftUrl !== latestRenderedUrl && !clip.captionsAreAssembled
  );
  const [preferDraft, setPreferDraft] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(clip.startSec);

  // Whenever a new edited/re-rendered output arrives, switch straight back to showing it.
  // If the user saved edits without re-rendering, default to the live edited draft instead of a stale quick-cut file.
  useEffect(() => {
    if (hasStaleRender) {
      setPreferDraft(true);
    } else if (latestRenderedUrl) {
      setPreferDraft(false);
    }
  }, [clip.renderRevision, clip.renderedRevision, hasStaleRender, latestRenderedUrl]);

  const showRendered = isReady && !hasStaleRender && !preferDraft;
  const canToggleDraft = isReady && !hasStaleRender && hasSeparateDraft;
  const videoSrc = showRendered ? latestRenderedUrl : fallbackDraftUrl;
  const videoKey = `${clip.id}:rev-${clip.renderRevision ?? 0}:rrev-${clip.renderedRevision ?? 0}:${clip.updatedAt ?? 0}:${
    latestRenderedUrl ?? fallbackDraftUrl ?? 'none'
  }:${showRendered ? 'ready' : 'draft'}`;
  const clipStart = showRendered ? 0 : clip.startSec;
  const clipEnd = showRendered
    ? Math.max(0.1, clip.exportResult?.duration || clip.endSec - clip.startSec)
    : Math.max(clip.startSec + 0.1, clip.endSec);

  // Keep local playhead synced to the current clip's start when clip or source revision swaps
  useEffect(() => {
    setCurrentTime(clipStart);
  }, [clip.id, clipStart, videoKey]);

  const totalDur = clip.captionsAreAssembled
    ? Math.max(0, clip.endSec - clip.startSec)
    : computeClipAssembledDuration(clip);

  const captionCount = clip.captions.filter((c) => c.text.trim().length > 0).length;
  const cutawayCount = clip.captionsAreAssembled ? 0 : clip.insertions.length;
  const captionStyle = clip.captionStyle ?? DEFAULT_CAPTION_STYLE;

  const evaluatedFraming = useMemo(
    () =>
      evaluateFramingAtTime(
        showRendered ? clip.startSec : currentTime,
        clip.settings,
        sourceWidth,
        sourceHeight
      ),
    [clip.settings, clip.startSec, currentTime, showRendered, sourceHeight, sourceWidth]
  );

  const previewDims = useMemo(
    () => resolveCanvasDimensions(clip.settings, sourceWidth || 1280, sourceHeight || 720),
    [clip.settings, sourceHeight, sourceWidth]
  );

  const activeSafeZone: SafeZonePlatform = showSafeZoneOverride
    ? clip.settings.safeZonePreset && clip.settings.safeZonePreset !== 'off'
      ? clip.settings.safeZonePreset
      : 'reels'
    : clip.settings.safeZonePreset ?? 'off';

  const clipSpan = Math.max(0.1, clip.endSec - clip.startSec);
  const clipOffset = Math.max(0, currentTime - clip.startSec);

  // Compute the clip's own active image cutaway overlay (positioned or unpositioned)
  const activeTimedImageCutaway = useMemo<SequenceImageItem | null>(() => {
    if (showRendered) return null;
    const imageItems = clip.insertions.filter(
      (it): it is SequenceImageItem => it.kind === 'image' && Boolean(it.imageUrl)
    );
    if (imageItems.length === 0) return null;

    // 1. Positioned cutaways matching the current clipOffset window
    const positionedMatch = imageItems.find((it) => {
      const at = it.insertAtSec ?? it.insertAtOffsetSec;
      if (typeof at !== 'number' || !Number.isFinite(at)) return false;
      const dur = Math.max(0.5, it.durationSec || 2);
      return clipOffset >= at && clipOffset <= at + dur;
    });
    if (positionedMatch) return positionedMatch;

    // 2. Unpositioned cutaways mapped to clip start ('before') or clip end ('after')
    const unpositioned = imageItems.filter((it) => {
      const at = it.insertAtSec ?? it.insertAtOffsetSec;
      return typeof at !== 'number' || !Number.isFinite(at);
    });
    if (unpositioned.length === 0) return null;
    const first = unpositioned[0];
    const dur = Math.min(clipSpan, Math.max(0.5, first.durationSec || 2));
    if (clip.insertionPlacement === 'before') {
      return clipOffset <= dur ? first : null;
    }
    return clipOffset >= Math.max(0, clipSpan - dur) ? first : null;
  }, [clip.insertionPlacement, clip.insertions, clipOffset, clipSpan, showRendered]);

  const normalizedCaptions = useMemo(
    () =>
      normalizeCaptionsForClip(clip.captions, {
        clipStartSec: clip.startSec,
        trimIntroSec: clip.trimIntroSec,
        captionsOffsetAppliedSec: clip.captionsOffsetAppliedSec,
        clipDuration: clipSpan,
        captionsAreAssembled: clip.captionsAreAssembled,
      }).captions,
    [
      clip.captions,
      clip.captionsAreAssembled,
      clip.captionsOffsetAppliedSec,
      clip.startSec,
      clip.trimIntroSec,
      clipSpan,
    ]
  );

  const expandedSegments = useMemo(
    () =>
      !showRendered && clip.burnCaptions && normalizedCaptions.length > 0
        ? expandCaptionDisplaySegments(
            normalizedCaptions,
            captionStyle.displayMode,
            captionStyle.preset,
            120,
            clipSpan
          )
        : [],
    [
      captionStyle.displayMode,
      captionStyle.preset,
      clip.burnCaptions,
      clipSpan,
      normalizedCaptions,
      showRendered,
    ]
  );

  const activeCaptionSeg = useMemo(() => {
    if (showRendered || !clip.burnCaptions || expandedSegments.length === 0) return null;
    if (activeTimedImageCutaway && !activeTimedImageCutaway.showCaptionsDuring) {
      return null;
    }
    return (
      expandedSegments.find((s) => clipOffset >= s.startSec && clipOffset <= s.endSec) ??
      null
    );
  }, [activeTimedImageCutaway, clip.burnCaptions, clipOffset, expandedSegments, showRendered]);

  // Explicitly reload video buffer whenever the active clip source/revision swaps
  useEffect(() => {
    const v = videoRef.current;
    const bg = bgVideoRef.current;
    if (v && videoSrc && shouldPreload) {
      try {
        v.load();
      } catch {
        // Ignore load errors before attach
      }
    }
    if (bg && videoSrc && shouldPreload) {
      try {
        bg.load();
      } catch {
        // Ignore load errors
      }
    }
  }, [shouldPreload, videoKey, videoSrc]);

  // Sync mute state
  useEffect(() => {
    const v = videoRef.current;
    if (v) v.muted = muted;
  }, [muted]);

  // Play only the active slide; pause all off-screen videos immediately
  useEffect(() => {
    const v = videoRef.current;
    const bg = bgVideoRef.current;
    if (!v) return;

    if (!isActive) {
      v.pause();
      bg?.pause();
      setIsPlaying(false);
      return;
    }

    if (!showRendered) {
      if (v.currentTime < clipStart || v.currentTime >= clipEnd - 0.1) {
        try {
          v.currentTime = clipStart;
        } catch {
          // Ignore seek errors before metadata loads
        }
      }
      if (bg && Math.abs(bg.currentTime - v.currentTime) > 0.3) {
        try {
          bg.currentTime = v.currentTime;
        } catch {
          // Ignore
        }
      }
    }

    v.muted = muted;
    void v
      .play()
      .then(() => {
        setIsPlaying(true);
        if (bg) {
          bg.currentTime = v.currentTime;
          void bg.play().catch(() => {});
        }
      })
      .catch(() => {
        // Fallback if browser blocks autoplay with sound
        setIsPlaying(false);
      });
  }, [clipEnd, clipStart, isActive, muted, showRendered, videoKey, videoSrc]);

  // Loop the active clip window and throttle draft caption time updates
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !isActive) return;

    const handleTimeUpdate = () => {
      const t = v.currentTime;
      if (!showRendered && t >= clipEnd - 0.05) {
        v.currentTime = clipStart;
        if (bgVideoRef.current) bgVideoRef.current.currentTime = clipStart;
        setCurrentTime(clipStart);
        return;
      }
      const now = performance.now();
      if (now - lastTimeFlushRef.current >= 120) {
        lastTimeFlushRef.current = now;
        setCurrentTime(t);
      }
    };

    const handleEnded = () => {
      if (!showRendered) {
        v.currentTime = clipStart;
        if (bgVideoRef.current) bgVideoRef.current.currentTime = clipStart;
      } else {
        v.currentTime = 0;
      }
      void v.play().catch(() => setIsPlaying(false));
    };

    const handleLoadedMetadata = () => {
      if (!showRendered && v.currentTime < clipStart) {
        try {
          v.currentTime = clipStart;
          if (bgVideoRef.current) bgVideoRef.current.currentTime = clipStart;
        } catch {
          // Ignore
        }
      }
    };

    v.addEventListener('timeupdate', handleTimeUpdate);
    v.addEventListener('ended', handleEnded);
    v.addEventListener('loadedmetadata', handleLoadedMetadata);
    return () => {
      v.removeEventListener('timeupdate', handleTimeUpdate);
      v.removeEventListener('ended', handleEnded);
      v.removeEventListener('loadedmetadata', handleLoadedMetadata);
    };
  }, [clipEnd, clipStart, isActive, showRendered, videoKey]);

  const handleTogglePlay = () => {
    const v = videoRef.current;
    const bg = bgVideoRef.current;
    if (!v) return;
    if (v.paused) {
      if (!showRendered && (v.currentTime < clipStart || v.currentTime >= clipEnd - 0.1)) {
        v.currentTime = clipStart;
      }
      void v
        .play()
        .then(() => {
          setIsPlaying(true);
          if (bg) {
            bg.currentTime = v.currentTime;
            void bg.play().catch(() => {});
          }
        })
        .catch(() => {});
    } else {
      v.pause();
      bg?.pause();
      setIsPlaying(false);
    }
  };

  // Draft aspect & framing layout styles
  const isVerticalDraft = !showRendered && clip.settings.aspectRatio !== 'original';
  const targetRatioNum =
    clip.settings.aspectRatio === '9:16'
      ? 9 / 16
      : clip.settings.aspectRatio === '4:5'
        ? 4 / 5
        : clip.settings.aspectRatio === '1:1'
          ? 1
          : null;
  const targetAspectCss =
    clip.settings.aspectRatio === '9:16'
      ? '9 / 16'
      : clip.settings.aspectRatio === '4:5'
        ? '4 / 5'
        : clip.settings.aspectRatio === '1:1'
          ? '1 / 1'
          : undefined;

  const isLetterbox = !showRendered && evaluatedFraming.framingMode === 'letterbox';
  const isBlurFit = !showRendered && evaluatedFraming.framingMode === 'blur-fit';
  const isCrop = !showRendered && evaluatedFraming.framingMode === 'crop';
  const isSplit = !showRendered && evaluatedFraming.framingMode === 'split';

  const shiftedFrameStyle = useMemo<React.CSSProperties | undefined>(() => {
    if ((!isLetterbox && !isBlurFit) || !targetRatioNum || sourceWidth <= 0 || sourceHeight <= 0) {
      return undefined;
    }
    const srcRatio = sourceWidth / sourceHeight;
    if (srcRatio <= targetRatioNum + 0.01) return { inset: 0 };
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
  }, [evaluatedFraming.offsetY, isBlurFit, isLetterbox, sourceHeight, sourceWidth, targetRatioNum]);

  const progressPct = useMemo(() => {
    const span = Math.max(0.1, clipEnd - clipStart);
    return clamp(((currentTime - clipStart) / span) * 100, 0, 100);
  }, [clipEnd, clipStart, currentTime]);

  return (
    <div
      ref={(el) => registerSlideEl(index, el)}
      data-reel-index={index}
      className="snap-start snap-always h-full w-full shrink-0 flex items-center justify-center px-3 py-3 sm:py-4 relative"
    >
      <div className="relative flex flex-col sm:flex-row items-center justify-center gap-4 max-h-full w-full max-w-4xl">
        {/* Vertical Reel Frame Wrapper (non-clipping so top-most captions never clip) */}
        <div
          className="relative shrink-0"
          style={{
            height: 'min(calc(100vh - 120px), 700px)',
            aspectRatio: isVerticalDraft && targetAspectCss ? targetAspectCss : '9 / 16',
            maxWidth: 'min(calc(100vw - 32px), 420px)',
          }}
        >
          {/* Inner Video / Scrim / Badges Card (clipped cleanly to rounded corners) */}
          <div className="relative w-full h-full bg-black rounded-2xl overflow-hidden border border-slate-700/80 shadow-2xl flex items-center justify-center">
            {/* Single Non-Wrapping Top Header Row (badges + View Draft + Mute never overlap) */}
            <div className="absolute top-0 inset-x-0 z-30 flex items-center justify-between gap-2 min-w-0 px-3 pt-3 pb-2.5 bg-gradient-to-b from-black/75 via-black/35 to-transparent pointer-events-none">
              <div className="flex items-center gap-1.5 min-w-0">
                {(() => {
                  const origin = getClipOriginBadge(clip);
                  return (
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wide whitespace-nowrap truncate min-w-0 ${
                        showRendered && origin.tone === 'worker'
                          ? 'bg-emerald-600/95 text-white'
                          : showRendered
                            ? 'bg-blue-600/95 text-white'
                            : hasStaleRender
                              ? 'bg-amber-600/95 text-white'
                              : 'bg-slate-900/85 text-amber-300 border border-amber-400/40'
                      }`}
                    >
                      {showRendered && <CheckCircle2 className="w-3 h-3 shrink-0" aria-hidden="true" />}
                      <span className="truncate">{showRendered ? origin.label : hasStaleRender ? origin.label : 'Draft'}</span>
                    </span>
                  );
                })()}
                <span className="px-1.5 py-0.5 rounded-md bg-black/65 text-white/90 font-mono text-[10px] tabular-nums whitespace-nowrap shrink-0">
                  {index + 1}/{total}
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0 pointer-events-auto">
                {canToggleDraft && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPreferDraft((prev) => !prev);
                    }}
                    className="h-7 px-2 rounded-md bg-black/65 text-[10px] font-medium text-white hover:bg-black/85 border border-white/20 transition-colors whitespace-nowrap shrink-0"
                  >
                    {showRendered ? 'View Draft' : 'View Ready'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleMute();
                  }}
                  aria-label={muted ? 'Unmute video' : 'Mute video'}
                  className="h-7 w-7 rounded-md bg-black/65 text-white hover:bg-black/85 border border-white/20 flex items-center justify-center transition-colors shrink-0"
                >
                  {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            {/* Clickable playback stage */}
            <button
              type="button"
              onClick={handleTogglePlay}
              aria-label={isPlaying ? `Pause ${clip.title}` : `Play ${clip.title}`}
              className="absolute inset-0 z-10 cursor-pointer focus-visible:outline-none"
            />

            {shouldPreload && videoSrc ? (
              isSplit && isVerticalDraft ? (
                <div className="relative w-full h-full flex flex-col overflow-hidden pointer-events-none z-0 bg-black">
                  <div className="relative w-full flex-1 overflow-hidden">
                    <video
                      key={`${videoKey}-top`}
                      ref={videoRef}
                      src={videoSrc}
                      muted={muted}
                      playsInline
                      preload={isActive ? 'auto' : 'metadata'}
                      style={{
                        objectPosition: `${splitFocusXToCropPositionPct(
                          evaluatedFraming.topFocusX,
                          sourceWidth,
                          sourceHeight,
                          clip.settings.aspectRatio
                        )}% ${Math.max(0, Math.min(100, 50 + evaluatedFraming.topOffsetY * 0.5))}%`,
                        transform:
                          evaluatedFraming.topZoom > 1.005
                            ? `scale(${evaluatedFraming.topZoom})`
                            : undefined,
                        transformOrigin: `${splitFocusXToCropPositionPct(
                          evaluatedFraming.topFocusX,
                          sourceWidth,
                          sourceHeight,
                          clip.settings.aspectRatio
                        )}% ${Math.max(0, Math.min(100, 50 + evaluatedFraming.topOffsetY * 0.5))}%`,
                      }}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  {(evaluatedFraming.splitDivider || evaluatedFraming.splitGapPx > 0) && (
                    <div
                      aria-hidden="true"
                      className="w-full shrink-0 flex items-center justify-center bg-black relative z-[1]"
                      style={{
                        height: `${Math.max(
                          evaluatedFraming.splitDivider ? 1 : 0,
                          evaluatedFraming.splitGapPx
                        )}px`,
                      }}
                    >
                      {evaluatedFraming.splitDivider && (
                        <div className="w-full h-px bg-white/80 shadow-[0_0_6px_rgba(0,0,0,0.65)]" />
                      )}
                    </div>
                  )}
                  <div className="relative w-full flex-1 overflow-hidden">
                    <video
                      key={`${videoKey}-bottom`}
                      ref={bgVideoRef}
                      src={videoSrc}
                      muted
                      playsInline
                      preload={isActive ? 'auto' : 'metadata'}
                      style={{
                        objectPosition: `${splitFocusXToCropPositionPct(
                          evaluatedFraming.bottomFocusX,
                          sourceWidth,
                          sourceHeight,
                          clip.settings.aspectRatio
                        )}% ${Math.max(0, Math.min(100, 50 + evaluatedFraming.bottomOffsetY * 0.5))}%`,
                        transform:
                          evaluatedFraming.bottomZoom > 1.005
                            ? `scale(${evaluatedFraming.bottomZoom})`
                            : undefined,
                        transformOrigin: `${splitFocusXToCropPositionPct(
                          evaluatedFraming.bottomFocusX,
                          sourceWidth,
                          sourceHeight,
                          clip.settings.aspectRatio
                        )}% ${Math.max(0, Math.min(100, 50 + evaluatedFraming.bottomOffsetY * 0.5))}%`,
                      }}
                      className="w-full h-full object-cover"
                    />
                  </div>
                </div>
              ) : (
                <>
                  {isBlurFit && isVerticalDraft && (
                    <>
                      <video
                        key={`${videoKey}-bg`}
                        ref={bgVideoRef}
                        src={videoSrc}
                        muted
                        playsInline
                        preload={isActive ? 'auto' : 'metadata'}
                        aria-hidden="true"
                        className="absolute inset-0 z-0 w-full h-full object-cover blur-lg scale-110 opacity-55 pointer-events-none"
                      />
                      {evaluatedFraming.cinemaVignette && (
                        <div
                          aria-hidden="true"
                          className="absolute inset-0 z-0 pointer-events-none"
                          style={{
                            background:
                              'radial-gradient(circle at 50% 50%, rgba(0,0,0,0) 44%, rgba(0,0,0,0.62) 100%)',
                          }}
                        />
                      )}
                    </>
                  )}
                  <video
                    key={videoKey}
                    ref={videoRef}
                    src={videoSrc}
                    muted={muted}
                    playsInline
                    preload={isActive ? 'auto' : 'metadata'}
                    style={
                      !showRendered && shiftedFrameStyle
                        ? { position: 'absolute', ...shiftedFrameStyle }
                        : isCrop && isVerticalDraft
                          ? {
                              objectPosition: `${evaluatedFraming.cropPositionPct}% ${Math.max(
                                0,
                                Math.min(100, 50 + evaluatedFraming.offsetY * 0.5)
                              )}%`,
                              transform:
                                evaluatedFraming.effectiveZoom > 1.005
                                  ? `scale(${evaluatedFraming.effectiveZoom})`
                                  : undefined,
                              transformOrigin: `${evaluatedFraming.cropPositionPct}% ${Math.max(
                                0,
                                Math.min(100, 50 + evaluatedFraming.offsetY * 0.5)
                              )}%`,
                            }
                          : undefined
                    }
                    className={`z-0 ${
                      !showRendered && shiftedFrameStyle
                        ? 'w-full object-contain'
                        : isCrop && isVerticalDraft
                          ? 'w-full h-full object-cover'
                          : 'w-full h-full object-contain'
                    } pointer-events-none`}
                  />
                </>
              )
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 text-slate-400 px-6 text-center z-0">
                <Film className="w-8 h-8 opacity-50" aria-hidden="true" />
                <span className="text-xs font-medium text-slate-300">{clip.title}</span>
                <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                  {formatTimecode(clip.startSec)} – {formatTimecode(clip.endSec)}
                </span>
              </div>
            )}

            {/* Clip's own timed Image Cutaway Overlay */}
            {activeTimedImageCutaway && (
              <div className="absolute inset-0 z-[14] pointer-events-none flex items-center justify-center bg-black">
                {activeTimedImageCutaway.fitMode === 'blur-fit' && (
                  <img
                    src={activeTimedImageCutaway.imageUrl}
                    alt=""
                    aria-hidden="true"
                    className="absolute inset-0 w-full h-full object-cover blur-lg scale-110 opacity-55"
                  />
                )}
                <img
                  src={activeTimedImageCutaway.imageUrl}
                  alt={activeTimedImageCutaway.label}
                  className={`relative w-full h-full ${
                    activeTimedImageCutaway.fitMode === 'crop' ? 'object-cover' : 'object-contain'
                  }`}
                />
              </div>
            )}

            {/* Isolated Safe-Zone Overlay layer (above video/cutaways, below chrome & captions) */}
            {activeSafeZone !== 'off' && (
              <div className="absolute inset-0 z-[18] pointer-events-none">
                <SafeZoneOverlay platform={activeSafeZone} />
              </div>
            )}

            {/* Split-mode / Blur-Fit / Active-Speaker seam & box overlay */}
            {showSeamsOverlay && isSplit && isVerticalDraft && (
              <div
                aria-hidden="true"
                className="absolute inset-0 z-[22] pointer-events-none"
              >
                <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 border-t-2 border-sky-400/85 flex justify-center">
                  <span className="-mt-3 px-2 py-0.5 rounded bg-slate-900/85 text-[9px] font-mono text-sky-200 border border-sky-400/50">
                    2-Up Seam · Top {evaluatedFraming.topFocusX}% / Bot {evaluatedFraming.bottomFocusX}%
                  </span>
                </div>
                <div
                  className="absolute top-[10%] w-[44%] h-[32%] -translate-x-1/2 rounded border border-dashed border-emerald-400/80"
                  style={{ left: `${Math.max(24, Math.min(76, evaluatedFraming.topFocusX))}%` }}
                />
                <div
                  className="absolute top-[58%] w-[44%] h-[32%] -translate-x-1/2 rounded border border-dashed border-sky-400/80"
                  style={{ left: `${Math.max(24, Math.min(76, evaluatedFraming.bottomFocusX))}%` }}
                />
              </div>
            )}
            {showSeamsOverlay && isBlurFit && isVerticalDraft && (
              <div
                aria-hidden="true"
                className="absolute inset-x-0 z-[22] pointer-events-none border-y border-dashed border-amber-300/80"
                style={{
                  top: shiftedFrameStyle?.top ?? '30%',
                  height: shiftedFrameStyle?.height ?? '40%',
                }}
              >
                <span className="absolute top-1 left-2 px-1.5 py-0.5 rounded bg-slate-950/80 text-[9px] font-mono text-amber-200">
                  Blur-Fit FG{clip.settings.lutPreset && clip.settings.lutPreset !== 'none' ? ` · ${clip.settings.lutPreset}` : ''}
                </span>
              </div>
            )}
            {showSeamsOverlay && isCrop && isVerticalDraft && (
              <div
                aria-hidden="true"
                className="absolute top-[16%] h-[42%] w-[52%] -translate-x-1/2 z-[22] pointer-events-none rounded-md border border-dashed border-emerald-400/80"
                style={{ left: `${Math.max(26, Math.min(74, evaluatedFraming.focusX))}%` }}
              >
                <span className="absolute -top-4 left-0 px-1.5 py-0.5 rounded bg-slate-950/85 text-[9px] font-mono text-emerald-200 whitespace-nowrap">
                  Speaker {Math.round(evaluatedFraming.focusX)}%
                  {evaluatedFraming.confidence !== undefined
                    ? ` · ${Math.round(evaluatedFraming.confidence * 100)}%`
                    : ''}
                </span>
              </div>
            )}

            {/* Center paused glyph */}
            {shouldPreload && isActive && !isPlaying && (
              <div className="absolute inset-0 z-[25] flex items-center justify-center pointer-events-none">
                <div className="w-12 h-12 rounded-full bg-black/55 border border-white/25 flex items-center justify-center text-white">
                  <Play className="w-5 h-5 ml-0.5" aria-hidden="true" />
                </div>
              </div>
            )}

            {/* Bottom info gradient bar */}
            <div className="absolute inset-x-0 bottom-0 z-[25] bg-gradient-to-t from-black/90 via-black/60 to-transparent pt-10 pb-3 px-3.5 space-y-2 pointer-events-none">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-white leading-snug line-clamp-2 drop-shadow">
                  {clip.title}
                </h3>
                <div className="text-[11px] font-mono text-white/85 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                  <span>
                    {clip.captionsAreAssembled
                      ? `Merged · ${totalDur.toFixed(1)}s`
                      : `${formatTimecode(clip.startSec)} – ${formatTimecode(clip.endSec)} · ${totalDur.toFixed(1)}s`}
                  </span>
                  <span>·</span>
                  <span>
                    {formatFramingSummary(
                      clip,
                      evaluatedFraming.framingMode,
                      evaluatedFraming.focusX,
                      evaluatedFraming.offsetY
                    )}
                  </span>
                </div>
              </div>

              {/* Thin progress bar */}
              <div className="h-0.5 w-full bg-white/25 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-500 transition-[width] duration-100"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          </div>

          {/* Dedicated Top-Most Caption Overlay Layer (above video, safe-zone, and chrome; never clipped) */}
          {activeCaptionSeg && (() => {
            const displayText = applyCaptionCase(activeCaptionSeg.text, captionStyle.textCase);
            const words = displayText.split(/\s+/).filter(Boolean);
            const centerRatio = computeCaptionCenterRatio(
              activeCaptionSeg.position || captionStyle.yPosition,
              previewDims.width,
              previewDims.height,
              sourceWidth,
              sourceHeight,
              evaluatedFraming.offsetY
            );
            const safeTopPct = clamp(
              Math.round(centerRatio * 100),
              activeSafeZone !== 'off' ? 18 : 16,
              activeSafeZone !== 'off' ? 72 : 76
            );
            const previewFontPx = Math.max(
              11,
              Math.min(19, Math.round(13 * captionStyle.fontSizeScale))
            );
            const usePill = Boolean(captionPill || captionStyle.pillBackdrop || captionStyle.preset === 'clean-box');
            const presetClass =
              captionStyle.preset === 'lower-third'
                ? `px-3 py-1 rounded bg-slate-900/92 border-l-4 border-blue-500 text-white shadow-lg ${
                    usePill ? 'ring-1 ring-white/15 backdrop-blur-sm' : ''
                  }`
                : usePill
                  ? 'px-2.5 py-1 rounded-lg bg-slate-950/82 border border-white/15 backdrop-blur-sm text-white shadow-[0_4px_16px_rgba(0,0,0,0.55)]'
                  : 'px-1.5 py-0.5 text-white drop-shadow-[0_2px_4px_rgba(0,0,0,0.95)]';
            const speakerIdx = captionStyle.speakerColorCoding
              ? clip.captions.findIndex((c) => c.text.trim() === activeCaptionSeg.text.trim())
              : -1;
            const speakerColor =
              captionStyle.speakerColorCoding && speakerIdx >= 0
                ? SPEAKER_ACCENT_HEX[(clip.captions[speakerIdx]?.speakerId ?? speakerIdx) % SPEAKER_ACCENT_HEX.length]
                : undefined;
            const renderEmphasis =
              Boolean(captionStyle.wordEmphasis) ||
              captionStyle.preset === 'karaoke' ||
              captionStyle.preset === 'highlight-word';
            return (
              <div className="absolute inset-0 z-40 pointer-events-none px-4 pt-14 pb-24">
                <div className="relative w-full h-full">
                  <div
                    className="absolute inset-x-0 flex justify-center -translate-y-1/2"
                    style={{ top: `${safeTopPct}%` }}
                  >
                    <div
                      className={`max-w-[92%] text-center font-bold leading-tight text-balance ${presetClass}`}
                      style={{
                        fontSize: `${previewFontPx}px`,
                        fontFamily: resolveCaptionFontStack(captionStyle.fontFamily),
                        ...(speakerColor ? { borderBottom: `2px solid ${speakerColor}` } : {}),
                        ...(resolveLutCssFilter(clip.settings.lutPreset) !== 'none' ? {} : {}),
                      }}
                    >
                      {renderEmphasis ? (
                        words.map((w, wIdx) => {
                          const isCur = wIdx === activeCaptionSeg.highlightWordIdx;
                          const isRevealed =
                            activeCaptionSeg.revealCount === undefined ||
                            wIdx < activeCaptionSeg.revealCount;
                          const isStrong =
                            Boolean(captionStyle.wordEmphasis) &&
                            (w.length >= 7 || /\d/.test(w) || /[!?]$/.test(w));
                          if (captionStyle.preset === 'highlight-word' && isCur) {
                            return (
                              <span
                                key={`${w}-${wIdx}`}
                                className="inline-block bg-blue-600 text-white px-1 rounded mx-0.5"
                              >
                                {w}
                              </span>
                            );
                          }
                          return (
                            <span
                              key={`${w}-${wIdx}`}
                              style={isStrong ? { color: speakerColor ?? '#fde047' } : undefined}
                              className={`mx-0.5 ${
                                isStrong ? 'font-extrabold underline decoration-amber-400/60 underline-offset-2' : ''
                              } ${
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
                </div>
              </div>
            );
          })()}
        </div>

        {/* Side Action Rail */}
        <div className="w-full sm:w-56 flex sm:flex-col items-stretch justify-between sm:justify-center gap-2.5 shrink-0">
          <div className="hidden sm:block rounded-xl border border-slate-700 bg-slate-900/90 p-3.5 space-y-2.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Clip Readiness
            </div>

            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-slate-300">
                  <MessageSquareText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Captions</span>
                </span>
                <span
                  className={`font-mono text-[11px] font-semibold tabular-nums ${
                    captionCount > 0 && clip.burnCaptions
                      ? 'text-emerald-400'
                      : captionCount > 0
                        ? 'text-sky-300'
                        : 'text-amber-400'
                  }`}
                >
                  {captionCount > 0
                    ? clip.burnCaptions
                      ? `${captionCount} lines`
                      : `${captionCount} (off)`
                    : 'Missing'}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-slate-300">
                  <ImageIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Cutaways</span>
                </span>
                <span
                  className={`font-mono text-[11px] font-semibold tabular-nums ${
                    cutawayCount > 0 ? 'text-sky-400' : 'text-slate-400'
                  }`}
                >
                  {clip.captionsAreAssembled
                    ? 'Merged'
                    : cutawayCount > 0
                      ? `${cutawayCount} added`
                      : 'None'}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-300">Framing</span>
                <span className="font-mono text-[11px] text-white truncate max-w-[115px]">
                  {clip.settings.aspectRatio === 'original' ? 'Original' : clip.settings.aspectRatio}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-300">Export</span>
                <span
                  className={`font-mono text-[11px] font-semibold tabular-nums ${
                    showRendered
                      ? 'text-emerald-400'
                      : hasStaleRender
                        ? 'text-amber-300'
                        : 'text-amber-400'
                  }`}
                >
                  {showRendered && clip.exportResult
                    ? formatBytes(clip.exportResult.size)
                    : hasStaleRender
                      ? 'Needs re-render'
                      : 'Not rendered'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex sm:flex-col items-center gap-2 w-full">
            <button
              type="button"
              onClick={handleTogglePlay}
              className="hidden sm:inline-flex w-full items-center justify-center gap-2 h-9 px-3 rounded-lg border border-slate-600 bg-slate-800 text-xs font-semibold text-white hover:bg-slate-700 transition-colors"
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{isPlaying ? 'Pause' : 'Play'}</span>
            </button>

            <button
              type="button"
              onClick={() => onEditClip(clip.id)}
              className="flex-1 sm:w-full inline-flex items-center justify-center gap-2 h-10 px-4 rounded-lg bg-blue-600 text-xs font-semibold text-white hover:bg-blue-500 transition-colors whitespace-nowrap"
            >
              <Pencil className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Edit Clip</span>
            </button>

            {canDownloadCurrent && latestRenderedUrl ? (
              <a
                key={`${clip.id}-rev-${clip.renderedRevision ?? clip.renderRevision ?? 1}`}
                href={latestRenderedUrl}
                download={
                  clip.exportResult?.filename ??
                  `${clip.id}-rev-${clip.renderedRevision ?? clip.renderRevision ?? 1}.mp4`
                }
                className="flex-1 sm:w-full inline-flex items-center justify-center gap-2 h-9 px-4 rounded-lg bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Download MP4</span>
              </a>
            ) : (
              <button
                type="button"
                onClick={() => (onQueueClip ? onQueueClip(clip.id) : onEditClip(clip.id))}
                title={
                  hasStaleRender
                    ? 'Edits saved — export again to update your MP4'
                    : 'Export this clip to enable downloading'
                }
                className={`flex-1 sm:w-full inline-flex items-center justify-center gap-2 h-9 px-4 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  hasStaleRender
                    ? 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                    : 'bg-slate-800 text-white hover:bg-slate-700'
                }`}
              >
                <Download className="w-3.5 h-3.5 shrink-0 opacity-75" aria-hidden="true" />
                <span>Export Video</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

export const ReelsFeedModal = React.memo(function ReelsFeedModal({
  clips,
  sourceUrl,
  sourceWidth,
  sourceHeight,
  onClose,
  onEditClip,
  onQueueClip,
}: ReelsFeedModalProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const slideRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const [stageFilter, setStageFilter] = useState<StageFilter>('all');
  const [activeIndex, setActiveIndex] = useState(0);
  const [muted, setMuted] = useState(false);
  const [showSafeZoneOverride, setShowSafeZoneOverride] = useState(false);
  const [showSeamsOverlay, setShowSeamsOverlay] = useState(true);
  const [captionPill, setCaptionPill] = useState(true);

  const isClipCurrentReady = useCallback((c: GeneratedClip) => isClipRenderCurrent(c), []);

  const counts = useMemo(() => {
    const ready = clips.filter(isClipCurrentReady).length;
    return {
      all: clips.length,
      before: clips.length - ready,
      ready,
    };
  }, [clips, isClipCurrentReady]);

  const filteredClips = useMemo(() => {
    if (stageFilter === 'before') return clips.filter((c) => !isClipCurrentReady(c));
    if (stageFilter === 'ready') return clips.filter(isClipCurrentReady);
    return clips;
  }, [clips, isClipCurrentReady, stageFilter]);

  const safeActiveIndex = Math.min(activeIndex, Math.max(0, filteredClips.length - 1));

  // Reset scroll to top when switching filter
  useEffect(() => {
    setActiveIndex(0);
    const el = scrollContainerRef.current;
    if (el) el.scrollTop = 0;
  }, [stageFilter]);

  const registerSlideEl = useCallback((idx: number, el: HTMLDivElement | null) => {
    if (el) {
      slideRefs.current.set(idx, el);
    } else {
      slideRefs.current.delete(idx);
    }
  }, []);

  // Track active slide via IntersectionObserver
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || filteredClips.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        let bestIdx = -1;
        let bestRatio = 0.4;
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= bestRatio) {
            const raw = entry.target.getAttribute('data-reel-index');
            const parsed = raw !== null ? Number(raw) : -1;
            if (parsed >= 0) {
              bestRatio = entry.intersectionRatio;
              bestIdx = parsed;
            }
          }
        }
        if (bestIdx >= 0) {
          setActiveIndex(bestIdx);
        }
      },
      {
        root: container,
        threshold: [0.4, 0.65, 0.85],
      }
    );

    slideRefs.current.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [filteredClips]);

  const scrollToIndex = useCallback(
    (nextIdx: number) => {
      const clamped = clamp(nextIdx, 0, Math.max(0, filteredClips.length - 1));
      const el = slideRefs.current.get(clamped);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setActiveIndex(clamped);
      }
    },
    [filteredClips.length]
  );

  // Keyboard navigation
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        scrollToIndex(safeActiveIndex + 1);
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        scrollToIndex(safeActiveIndex - 1);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose, safeActiveIndex, scrollToIndex]);

  const filterOptions: { id: StageFilter; label: string; count: number }[] = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'before', label: 'Before Edit', count: counts.before },
    { id: 'ready', label: 'Edited/Ready', count: counts.ready },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/95 text-white flex flex-col"
      role="dialog"
      aria-modal="true"
      aria-label="Reels Preview Feed"
    >
      {/* Top Bar */}
      <div className="px-4 sm:px-6 h-14 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0 bg-slate-950">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <Film className="w-4 h-4 text-blue-400" aria-hidden="true" />
            <h2 className="text-sm font-semibold tracking-tight text-white whitespace-nowrap">
              Reels Feed
            </h2>
          </div>

          <div
            role="tablist"
            aria-label="Filter reels by stage"
            className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-900 border border-slate-700 overflow-x-auto"
          >
            {filterOptions.map((opt) => {
              const active = stageFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStageFilter(opt.id)}
                  className={`h-7 px-2.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors tabular-nums ${
                    active
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  {opt.label} ({opt.count})
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setCaptionPill((prev) => !prev)}
            className={`hidden sm:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
              captionPill
                ? 'border-blue-400/70 bg-blue-500/20 text-blue-100'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
            title="Toggle subtle dark pill backdrop behind captions for readability on black or bright frames"
          >
            <MessageSquareText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Caption Pill</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSeamsOverlay((prev) => !prev)}
            className={`hidden sm:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
              showSeamsOverlay
                ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-100'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
            title="Toggle active-speaker boxes and Blur-Fit / 2-Up seam guides on Draft clips"
          >
            <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Seams</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSafeZoneOverride((prev) => !prev)}
            className={`hidden sm:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
              showSafeZoneOverride
                ? 'border-rose-400/70 bg-rose-500/20 text-rose-200'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
            title="Toggle Safe-Zone preview overlay across Draft clips"
          >
            <Shield className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Safe Zone</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Reels Feed"
            className="inline-flex items-center justify-center h-8 w-8 rounded-lg border border-slate-700 bg-slate-900 text-slate-300 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Snap-Scrolling Feed Body */}
      <div className="relative flex-1 min-h-0">
        {filteredClips.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center gap-3 px-6 text-center text-slate-400">
            <Film className="w-9 h-9 opacity-45" aria-hidden="true" />
            <p className="text-sm font-medium text-slate-200">
              No clips in &ldquo;{filterOptions.find((f) => f.id === stageFilter)?.label}&rdquo;
            </p>
            <p className="text-xs text-slate-400 max-w-sm">
              {stageFilter === 'ready'
                ? 'Export a clip or run the Batch Export Queue to preview rendered videos here.'
                : 'Switch back to All to inspect every clip in your project.'}
            </p>
            <button
              type="button"
              onClick={() => setStageFilter('all')}
              className="mt-1 h-8 px-3 rounded-lg bg-blue-600 text-xs font-semibold text-white hover:bg-blue-500"
            >
              Show All Clips
            </button>
          </div>
        ) : (
          <div
            ref={scrollContainerRef}
            className="h-full w-full overflow-y-auto snap-y snap-mandatory overscroll-contain"
          >
            {filteredClips.map((clip, idx) => (
              <ReelSlide
                key={clip.id}
                clip={clip}
                index={idx}
                total={filteredClips.length}
                isActive={idx === safeActiveIndex}
                shouldPreload={Math.abs(idx - safeActiveIndex) <= 1}
                muted={muted}
                showSafeZoneOverride={showSafeZoneOverride}
                showSeamsOverlay={showSeamsOverlay}
                captionPill={captionPill}
                sourceUrl={sourceUrl}
                sourceWidth={sourceWidth}
                sourceHeight={sourceHeight}
                onToggleMute={() => setMuted((prev) => !prev)}
                onEditClip={(clipId) => {
                  onClose();
                  onEditClip(clipId);
                }}
                onQueueClip={onQueueClip}
                registerSlideEl={registerSlideEl}
              />
            ))}
          </div>
        )}

        {/* Floating Up / Down snap buttons on desktop */}
        {filteredClips.length > 1 && (
          <div className="hidden md:flex flex-col items-center gap-2 absolute right-5 top-1/2 -translate-y-1/2 z-40">
            <button
              type="button"
              disabled={safeActiveIndex <= 0}
              onClick={() => scrollToIndex(safeActiveIndex - 1)}
              aria-label="Previous clip"
              className="h-9 w-9 rounded-full border border-slate-700 bg-slate-900/90 text-white hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center transition-colors"
            >
              <ChevronUp className="w-4 h-4" />
            </button>
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              {safeActiveIndex + 1}/{filteredClips.length}
            </span>
            <button
              type="button"
              disabled={safeActiveIndex >= filteredClips.length - 1}
              onClick={() => scrollToIndex(safeActiveIndex + 1)}
              aria-label="Next clip"
              className="h-9 w-9 rounded-full border border-slate-700 bg-slate-900/90 text-white hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center transition-colors"
            >
              <ChevronDown className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
});
