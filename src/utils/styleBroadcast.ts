import {
  CaptionLine,
  CaptionStyleSettings,
  DEFAULT_CAPTION_STYLE,
  GeneratedClip,
} from '../types/studio';
import {
  clampHeadroomPct,
  CueTransitionMode,
  FramingMode,
  FramingSegment,
  resolveEffectiveFramingMode,
  SafeZonePlatform,
} from './exportPresets';
import { clamp, roundSeconds } from './time';

export interface NormalizedFramingKeyframe {
  relStart: number; // 0..1 proportion of template clip duration
  relEnd: number;   // 0..1 proportion of template clip duration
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
  splitForced?: boolean;
  isSceneCut?: boolean;
}

export interface ClipStyleTemplate {
  sourceClipId: string;
  sourceTitle: string;
  sourceStartSec: number;
  sourceEndSec: number;
  sourceCaptions: CaptionLine[];
  aspectRatio: GeneratedClip['settings']['aspectRatio'];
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
  splitForced?: boolean;
  cueTransitionMode: CueTransitionMode;
  speakerHoldSec?: number;
  lowConfidenceFallback?: 'hold' | 'blur-fit';
  /** Full per-cut / active-speaker framing keyframes normalized to [0..1] clip progress. */
  framingSegments: NormalizedFramingKeyframe[];
  safeZonePreset: SafeZonePlatform;
  stripSourceBars: boolean;
  sourceCropRect: GeneratedClip['settings']['sourceCropRect'];
  lutPreset: GeneratedClip['settings']['lutPreset'];
  loudnessNormalize: boolean;
  beatSyncPunchIn: boolean;
  brandKitId?: string;
  captionStyle: CaptionStyleSettings;
}

export function extractClipStyleTemplate(clip: GeneratedClip): ClipStyleTemplate {
  const clipStart = clip.startSec;
  const clipDur = Math.max(0.1, clip.endSec - clip.startSec);
  const rawSegments = [...(clip.settings.framingSegments ?? [])].sort(
    (a, b) => a.startSec - b.startSec
  );

  const primarySeg = rawSegments[0];
  const framingMode: FramingMode = primarySeg?.mode ?? clip.settings.framingMode;
  const focusX = primarySeg?.focusX ?? clip.settings.focusX;
  const topFocusX = primarySeg?.topFocusX ?? clip.settings.topFocusX ?? 25;
  const bottomFocusX = primarySeg?.bottomFocusX ?? clip.settings.bottomFocusX ?? 75;
  const offsetY = primarySeg?.offsetY ?? clip.settings.offsetY ?? 0;

  const topOffsetY = primarySeg?.topOffsetY ?? clip.settings.topOffsetY ?? 0;
  const bottomOffsetY = primarySeg?.bottomOffsetY ?? clip.settings.bottomOffsetY ?? 0;
  const zoom = primarySeg?.zoom ?? clip.settings.zoom ?? 1;
  const topZoom = primarySeg?.topZoom ?? clip.settings.topZoom ?? 1;
  const bottomZoom = primarySeg?.bottomZoom ?? clip.settings.bottomZoom ?? 1;
  const punchInZoom = Boolean(primarySeg?.punchInZoom ?? clip.settings.punchInZoom);
  const splitDivider = primarySeg?.splitDivider ?? clip.settings.splitDivider ?? true;
  const splitGapPx = primarySeg?.splitGapPx ?? clip.settings.splitGapPx ?? (framingMode === 'split' ? 4 : 0);
  const cinemaVignette = Boolean(primarySeg?.cinemaVignette ?? clip.settings.cinemaVignette);
  const headroomPct = clampHeadroomPct(clip.settings.headroomPct);
  const splitForced = primarySeg?.splitForced ?? clip.settings.splitForced;

  let normalizedSegments: NormalizedFramingKeyframe[];
  if (rawSegments.length > 0) {
    normalizedSegments = rawSegments.map((seg) => ({
      relStart: clamp((seg.startSec - clipStart) / clipDur, 0, 1),
      relEnd: clamp((seg.endSec - clipStart) / clipDur, 0, 1),
      mode: seg.mode,
      focusX: Math.round(clamp(seg.focusX, 0, 100)),
      topFocusX: Math.round(clamp(seg.topFocusX ?? topFocusX, 0, 100)),
      bottomFocusX: Math.round(clamp(seg.bottomFocusX ?? bottomFocusX, 0, 100)),
      offsetY: Math.round(clamp(seg.offsetY ?? offsetY, -100, 100)),
      topOffsetY: Math.round(clamp(seg.topOffsetY ?? topOffsetY, -100, 100)),
      bottomOffsetY: Math.round(clamp(seg.bottomOffsetY ?? bottomOffsetY, -100, 100)),
      zoom: clamp(seg.zoom ?? zoom, 1, 1.35),
      topZoom: clamp(seg.topZoom ?? topZoom, 1, 1.35),
      bottomZoom: clamp(seg.bottomZoom ?? bottomZoom, 1, 1.35),
      punchInZoom: Boolean(seg.punchInZoom ?? punchInZoom),
      splitDivider: seg.splitDivider ?? splitDivider,
      splitGapPx: Math.round(clamp(seg.splitGapPx ?? splitGapPx, 0, 12)),
      cinemaVignette: Boolean(seg.cinemaVignette ?? cinemaVignette),
      ...(seg.confidence !== undefined ? { confidence: seg.confidence } : {}),
      ...(seg.splitForced !== undefined ? { splitForced: seg.splitForced } : {}),
      ...(seg.isSceneCut ? { isSceneCut: true } : {}),
    }));
    normalizedSegments[0].relStart = 0;
    normalizedSegments[normalizedSegments.length - 1].relEnd = 1;
    for (let i = 1; i < normalizedSegments.length; i++) {
      normalizedSegments[i].relStart = normalizedSegments[i - 1].relEnd;
    }
    normalizedSegments = normalizedSegments.filter((s) => s.relEnd - s.relStart > 0.005);
  } else {
    normalizedSegments = [];
  }

  if (normalizedSegments.length === 0) {
    normalizedSegments = [
      {
        relStart: 0,
        relEnd: 1,
        mode: framingMode,
        focusX: Math.round(clamp(focusX, 0, 100)),
        topFocusX: Math.round(clamp(topFocusX, 0, 100)),
        bottomFocusX: Math.round(clamp(bottomFocusX, 0, 100)),
        offsetY: Math.round(clamp(offsetY, -100, 100)),
        topOffsetY: Math.round(clamp(topOffsetY, -100, 100)),
        bottomOffsetY: Math.round(clamp(bottomOffsetY, -100, 100)),
        zoom: clamp(zoom, 1, 1.35),
        topZoom: clamp(topZoom, 1, 1.35),
        bottomZoom: clamp(bottomZoom, 1, 1.35),
        punchInZoom,
        splitDivider,
        splitGapPx: Math.round(clamp(splitGapPx, 0, 12)),
        cinemaVignette,
      },
    ];
  }

  return {
    sourceClipId: clip.id,
    sourceTitle: clip.title,
    sourceStartSec: clip.startSec,
    sourceEndSec: clip.endSec,
    sourceCaptions: clip.captions.filter((l) => l.text.trim().length > 0),
    aspectRatio: clip.settings.aspectRatio,
    framingMode,
    focusX: Math.round(clamp(focusX, 0, 100)),
    topFocusX: Math.round(clamp(topFocusX, 0, 100)),
    bottomFocusX: Math.round(clamp(bottomFocusX, 0, 100)),
    offsetY: Math.round(clamp(offsetY, -100, 100)),
    topOffsetY: Math.round(clamp(topOffsetY, -100, 100)),
    bottomOffsetY: Math.round(clamp(bottomOffsetY, -100, 100)),
    zoom: clamp(zoom, 1, 1.35),
    topZoom: clamp(topZoom, 1, 1.35),
    bottomZoom: clamp(bottomZoom, 1, 1.35),
    punchInZoom,
    splitDivider,
    splitGapPx: Math.round(clamp(splitGapPx, 0, 12)),
    cinemaVignette,
    headroomPct,
    ...(splitForced !== undefined ? { splitForced } : {}),
    cueTransitionMode: clip.settings.cueTransitionMode ?? 'step',
    speakerHoldSec: clip.settings.speakerHoldSec ?? 1.8,
    lowConfidenceFallback: clip.settings.lowConfidenceFallback ?? 'hold',
    framingSegments: normalizedSegments,
    safeZonePreset: clip.settings.safeZonePreset ?? 'off',
    stripSourceBars: Boolean(clip.settings.stripSourceBars),
    sourceCropRect: clip.settings.sourceCropRect ?? null,
    lutPreset: clip.settings.lutPreset ?? 'none',
    loudnessNormalize: Boolean(clip.settings.loudnessNormalize),
    beatSyncPunchIn: Boolean(clip.settings.beatSyncPunchIn),
    ...(clip.brandKitId ? { brandKitId: clip.brandKitId } : {}),
    captionStyle: {
      ...DEFAULT_CAPTION_STYLE,
      ...(clip.captionStyle ?? {}),
    },
  };
}

function mapTemplateSegmentsToClip(
  clip: GeneratedClip,
  template: ClipStyleTemplate
): FramingSegment[] {
  const start = clip.startSec;
  const end = Math.max(start + 0.1, clip.endSec);
  const dur = end - start;
  const stamp = Date.now();

  if (template.framingSegments.length === 0) {
    const resolved = resolveEffectiveFramingMode({
      requestedMode: template.framingMode,
      topFocusX: template.topFocusX,
      bottomFocusX: template.bottomFocusX,
      topOffsetY: template.topOffsetY,
      bottomOffsetY: template.bottomOffsetY,
      detectedSpeakerCount: clip.settings.detectedSpeakerCount,
      splitForced: template.splitForced,
    });
    return [
      {
        id: `seg-${clip.id}-1-${stamp}`,
        startSec: roundSeconds(start),
        endSec: roundSeconds(end),
        focusX: template.focusX,
        topFocusX: template.topFocusX,
        bottomFocusX: template.bottomFocusX,
        offsetY: template.offsetY,
        topOffsetY: template.topOffsetY,
        bottomOffsetY: template.bottomOffsetY,
        zoom: template.zoom,
        topZoom: template.topZoom,
        bottomZoom: template.bottomZoom,
        punchInZoom: template.punchInZoom,
        splitDivider: template.splitDivider,
        splitGapPx: template.splitGapPx,
        cinemaVignette: template.cinemaVignette,
        ...(clip.settings.detectedSpeakerCount !== undefined
          ? { detectedSpeakerCount: clip.settings.detectedSpeakerCount }
          : {}),
        ...(resolved.mode === 'split' && template.splitForced ? { splitForced: true } : {}),
        mode: resolved.mode,
      },
    ];
  }

  const mapped: FramingSegment[] = template.framingSegments.map((kf, idx) => {
    const resolved = resolveEffectiveFramingMode({
      requestedMode: kf.mode,
      topFocusX: kf.topFocusX,
      bottomFocusX: kf.bottomFocusX,
      topOffsetY: kf.topOffsetY,
      bottomOffsetY: kf.bottomOffsetY,
      detectedSpeakerCount: clip.settings.detectedSpeakerCount,
      splitForced: kf.splitForced ?? template.splitForced,
    });
    return {
      id: `seg-${clip.id}-${idx + 1}-${stamp}`,
      startSec: roundSeconds(start + kf.relStart * dur),
      endSec: roundSeconds(start + kf.relEnd * dur),
      focusX: kf.focusX,
      topFocusX: kf.topFocusX,
      bottomFocusX: kf.bottomFocusX,
      offsetY: kf.offsetY,
      topOffsetY: kf.topOffsetY,
      bottomOffsetY: kf.bottomOffsetY,
      zoom: kf.zoom,
      topZoom: kf.topZoom,
      bottomZoom: kf.bottomZoom,
      punchInZoom: kf.punchInZoom,
      splitDivider: kf.splitDivider,
      splitGapPx: kf.splitGapPx,
      cinemaVignette: kf.cinemaVignette,
      ...(kf.confidence !== undefined ? { confidence: kf.confidence } : {}),
      ...(clip.settings.detectedSpeakerCount !== undefined
        ? { detectedSpeakerCount: clip.settings.detectedSpeakerCount }
        : {}),
      ...(resolved.mode === 'split' && (kf.splitForced ?? template.splitForced)
        ? { splitForced: true }
        : {}),
      ...(kf.isSceneCut ? { isSceneCut: true } : {}),
      mode: resolved.mode,
    };
  });

  mapped[0].startSec = roundSeconds(start);
  for (let i = 1; i < mapped.length; i++) {
    mapped[i].startSec = mapped[i - 1].endSec;
    if (mapped[i].endSec < mapped[i].startSec + 0.05) {
      mapped[i].endSec = roundSeconds(Math.min(end, mapped[i].startSec + 0.05));
    }
  }
  mapped[mapped.length - 1].endSec = roundSeconds(end);
  return mapped.filter((s, idx) => idx === 0 || s.endSec > s.startSec);
}

export function summarizeStyleTemplate(tpl: ClipStyleTemplate): string {
  const modeLabel =
    tpl.framingMode === 'letterbox'
      ? 'Fit (Black Bars)'
      : tpl.framingMode === 'blur-fit'
        ? 'Blur-Fit'
        : tpl.framingMode === 'split'
          ? `Split ${Math.round(tpl.topFocusX)}%/${Math.round(tpl.bottomFocusX)}%`
          : `Crop ${Math.round(tpl.focusX)}%`;
  const cutsPart =
    tpl.framingSegments.length > 1
      ? ` (${tpl.framingSegments.length} reframe cuts · ${tpl.cueTransitionMode})`
      : '';
  const yPart =
    tpl.offsetY !== 0 ? ` Y ${tpl.offsetY > 0 ? `+${tpl.offsetY}` : tpl.offsetY}%` : '';
  const safePart = tpl.safeZonePreset !== 'off' ? ` · ${tpl.safeZonePreset}` : '';
  const lutPart = tpl.lutPreset && tpl.lutPreset !== 'none' ? ` · LUT:${tpl.lutPreset}` : '';
  const lufsPart = tpl.loudnessNormalize ? ' · -14LUFS' : '';
  const capFont = tpl.captionStyle.fontFamily ?? 'inter';
  return `${tpl.aspectRatio === 'original' ? 'Original' : tpl.aspectRatio} ${modeLabel}${cutsPart}${yPart}${safePart}${lutPart}${lufsPart} · ${tpl.captionStyle.preset} (${capFont}, ${tpl.captionStyle.fontSizePreset.toUpperCase()}, ${tpl.captionStyle.textCase}, ${tpl.captionStyle.yPosition})`;
}

export interface ApplyStyleOptions {
  seedCaptionsFromOverlap?: boolean;
}

function seedCaptionsForClipFromOverlap(
  targetClip: GeneratedClip,
  template: ClipStyleTemplate
): CaptionLine[] {
  if (template.sourceCaptions.length === 0) return [];
  const targetStart = targetClip.startSec;
  const targetEnd = targetClip.endSec;
  const targetDur = Math.max(0.1, targetEnd - targetStart);
  const seeded: CaptionLine[] = [];

  for (let i = 0; i < template.sourceCaptions.length; i++) {
    const line = template.sourceCaptions[i];
    const absStart = template.sourceStartSec + line.startSec;
    const absEnd = template.sourceStartSec + line.endSec;
    const overlapStart = Math.max(targetStart, absStart);
    const overlapEnd = Math.min(targetEnd, absEnd);
    if (overlapEnd - overlapStart < 0.25) continue;

    const relStart = Number(Math.max(0, Math.min(targetDur, overlapStart - targetStart)).toFixed(2));
    const relEnd = Number(Math.max(relStart + 0.1, Math.min(targetDur, overlapEnd - targetStart)).toFixed(2));
    seeded.push({
      id: `cap-seed-${targetClip.id}-${i}-${Date.now()}`,
      startSec: relStart,
      endSec: relEnd,
      text: line.text,
      position: template.captionStyle.yPosition,
    });
  }

  return seeded;
}

/**
 * Copies full framing configuration — framingMode, focusX, Split pane focusX, offsetY,
 * Safe-Zone preset, per-cut / active-speaker framingSegments keyframes, cueTransitionMode,
 * and caption visual styling — without overwriting transcript lines, cutaways, or trim ranges.
 * When `respectOverrides` is true, clips marked with `hasStyleOverride` are skipped.
 * When `options.seedCaptionsFromOverlap` is true, clips with NO existing captions receive
 * any overlapping caption lines from the template clip's source time window.
 */
export function applyStyleTemplateToClips(
  clips: GeneratedClip[],
  template: ClipStyleTemplate,
  respectOverrides: boolean,
  options: ApplyStyleOptions = {}
): {
  nextClips: GeneratedClip[];
  updatedCount: number;
  skippedCount: number;
  seededClipCount: number;
  propagatedKeyframesCount: number;
} {
  let updatedCount = 0;
  let skippedCount = 0;
  let seededClipCount = 0;
  let propagatedKeyframesCount = 0;

  const nextClips = clips.map((clip) => {
    if (clip.id === template.sourceClipId) {
      return clip;
    }
    if (respectOverrides && clip.hasStyleOverride) {
      skippedCount++;
      return clip;
    }

    const updatedSegments = mapTemplateSegmentsToClip(clip, template);
    if (updatedSegments.length > 1) {
      propagatedKeyframesCount += updatedSegments.length;
    }

    const hasExistingCaptions = clip.captions.some((l) => l.text.trim().length > 0);
    let nextCaptions = clip.captions.map((line) => ({
      ...line,
      position: template.captionStyle.yPosition,
    }));

    if (options.seedCaptionsFromOverlap && !hasExistingCaptions && !clip.captionsAreAssembled) {
      const seeded = seedCaptionsForClipFromOverlap(clip, template);
      if (seeded.length > 0) {
        nextCaptions = seeded;
        seededClipCount++;
      }
    }

    updatedCount++;
    return {
      ...clip,
      settings: {
        ...clip.settings,
        aspectRatio: template.aspectRatio,
        framingMode: updatedSegments[0]?.mode ?? template.framingMode,
        focusX: updatedSegments[0]?.focusX ?? template.focusX,
        topFocusX: updatedSegments[0]?.topFocusX ?? template.topFocusX,
        bottomFocusX: updatedSegments[0]?.bottomFocusX ?? template.bottomFocusX,
        offsetY: updatedSegments[0]?.offsetY ?? template.offsetY,
        topOffsetY: updatedSegments[0]?.topOffsetY ?? template.topOffsetY,
        bottomOffsetY: updatedSegments[0]?.bottomOffsetY ?? template.bottomOffsetY,
        zoom: updatedSegments[0]?.zoom ?? template.zoom,
        topZoom: updatedSegments[0]?.topZoom ?? template.topZoom,
        bottomZoom: updatedSegments[0]?.bottomZoom ?? template.bottomZoom,
        punchInZoom: updatedSegments[0]?.punchInZoom ?? template.punchInZoom,
        splitDivider: updatedSegments[0]?.splitDivider ?? template.splitDivider,
        splitGapPx: updatedSegments[0]?.splitGapPx ?? template.splitGapPx,
        cinemaVignette: updatedSegments[0]?.cinemaVignette ?? template.cinemaVignette,
        headroomPct: clampHeadroomPct(template.headroomPct),
        ...(updatedSegments[0]?.mode === 'split' && template.splitForced
          ? { splitForced: true }
          : { splitForced: false }),
        cueTransitionMode: template.cueTransitionMode,
        speakerHoldSec: template.speakerHoldSec ?? 1.8,
        lowConfidenceFallback: template.lowConfidenceFallback ?? 'hold',
        safeZonePreset: template.safeZonePreset,
        stripSourceBars: template.stripSourceBars,
        sourceCropRect: template.sourceCropRect,
        lutPreset: template.lutPreset ?? 'none',
        loudnessNormalize: template.loudnessNormalize,
        beatSyncPunchIn: template.beatSyncPunchIn,
        framingSegments: updatedSegments,
      },
      ...(template.brandKitId ? { brandKitId: template.brandKitId } : {}),
      captionStyle: {
        ...template.captionStyle,
      },
      // Preserve existing caption text/timings and cutaways; sync yPosition only.
      captions: nextCaptions,
    };
  });

  return {
    nextClips,
    updatedCount,
    skippedCount,
    seededClipCount,
    propagatedKeyframesCount,
  };
}
