import type {
  ClipManifest,
  ManifestCaption,
  ManifestCaptionStyle,
  ManifestFraming,
  ManifestSegment,
} from '../types/manifest';
import { DEFAULT_CAPTION_STYLE, GeneratedClip } from '../types/studio';
import { sanitizeAndClampCaptions } from './captionCanvas';
import {
  clampHeadroomPct,
  clampSplitPaneSeparation,
  resolveEffectiveFramingMode,
} from './exportPresets';
import { buildSplicedSequenceForClip, getInsertionDuration } from './sequenceBuilder';
import { buildShotPlanFromClip } from './shotPlanBuilder';
import { roundSeconds } from './time';

export const STANDARD_EXPORT_FPS = 30 as const;
export const STANDARD_AUDIO_HZ = 48000 as const;

export interface BuildClipManifestOptions {
  /** Optional map from SequenceItem.id -> uploaded remote/helper assetKey */
  assetKeysByItemId?: Record<string, string>;
  /** Optional source video asset key used for main clip segments */
  mainSourceAssetKey?: string;
}

/**
 * Compiles any GeneratedClip into the single canonical ClipManifest format
 * (30fps CFR, 48kHz audio, pause-spliced segments, remapped captions, framing).
 */
export function buildClipManifest(
  clip: GeneratedClip,
  options?: BuildClipManifestOptions
): ClipManifest {
  const spliced = buildSplicedSequenceForClip(clip);
  const timelineById = new Map(spliced.timelineMap.map((entry) => [entry.itemId, entry]));
  const totalDurationSec = Math.max(0.1, roundSeconds(spliced.totalDuration));

  const segments: ManifestSegment[] = spliced.items.map((item) => {
    const entry = timelineById.get(item.id);
    const isMain = entry?.kind === 'main';

    if (item.kind === 'image') {
      const dur = roundSeconds(getInsertionDuration(item));
      const assetKey = options?.assetKeysByItemId?.[item.id];
      return {
        kind: 'image_cutaway',
        startSec: 0,
        endSec: dur,
        durationSec: dur,
        audioMode: 'silence',
        ...(assetKey ? { assetKey } : {}),
        label: item.label,
        framingMode: item.fitMode,
      };
    }

    const segStart = roundSeconds(Math.max(0, item.startSec));
    const segEnd = roundSeconds(Math.max(segStart + 0.1, item.endSec));
    const dur = roundSeconds(segEnd - segStart);
    const customAssetKey = options?.assetKeysByItemId?.[item.id];
    const assetKey = isMain ? customAssetKey ?? options?.mainSourceAssetKey : customAssetKey;

    return {
      kind: isMain ? 'main' : 'video_cutaway',
      startSec: segStart,
      endSec: segEnd,
      durationSec: dur,
      audioMode: isMain ? 'original' : 'cutaway',
      ...(assetKey ? { assetKey } : {}),
      label: item.label,
      framingMode: item.mode,
      focusX: item.focusX,
      topFocusX: item.topFocusX ?? 25,
      bottomFocusX: item.bottomFocusX ?? 75,
      offsetY: item.offsetY ?? 0,
    };
  });

  const clampedCaptions = sanitizeAndClampCaptions(spliced.assembledCaptions, totalDurationSec);
  const captions: ManifestCaption[] = clampedCaptions
    .filter((c) => c.text.trim().length > 0)
    .map((c) => {
      const capStart = roundSeconds(c.startSec);
      const capEnd = roundSeconds(c.endSec);
      const words =
        c.words && c.words.length > 0
          ? c.words
              .map((w) => {
                const ws = Math.max(capStart, Math.min(capEnd, roundSeconds(w.startSec)));
                const we = Math.max(ws + 0.04, Math.min(capEnd, roundSeconds(w.endSec)));
                return {
                  word: w.word.trim(),
                  startSec: ws,
                  endSec: Math.min(capEnd, we),
                };
              })
              .filter((w) => w.word.length > 0 && w.endSec >= w.startSec)
          : undefined;
      return {
        startSec: capStart,
        endSec: capEnd,
        text: c.text.trim(),
        position: c.position,
        ...(typeof c.speakerId === 'number' ? { speakerId: c.speakerId } : {}),
        ...(c.speakerLabel ? { speakerLabel: c.speakerLabel } : {}),
        ...(words && words.length > 0 ? { words } : {}),
      };
    });

  const rawStyle = clip.captionStyle ?? DEFAULT_CAPTION_STYLE;
  const captionStyle: ManifestCaptionStyle = {
    preset: rawStyle.preset,
    displayMode: rawStyle.displayMode,
    fontSizePreset: rawStyle.fontSizePreset,
    fontSizeScale: rawStyle.fontSizeScale,
    fontFamily: rawStyle.fontFamily ?? 'inter',
    textCase: rawStyle.textCase,
    yPosition: rawStyle.yPosition,
    ...(rawStyle.pillBackdrop !== undefined ? { pillBackdrop: rawStyle.pillBackdrop } : {}),
    ...(rawStyle.speakerColorCoding !== undefined
      ? { speakerColorCoding: rawStyle.speakerColorCoding }
      : {}),
    ...(rawStyle.wordEmphasis !== undefined ? { wordEmphasis: rawStyle.wordEmphasis } : {}),
  };

  const clipStart = clip.startSec;
  const keyframes = (clip.settings.framingSegments ?? [])
    .slice()
    .sort((a, b) => a.startSec - b.startSec)
    .map((seg) => {
      const rawTopX = Math.round(seg.topFocusX ?? clip.settings.topFocusX ?? 25);
      const rawBotX = Math.round(seg.bottomFocusX ?? clip.settings.bottomFocusX ?? 75);
      const topOff = Math.round(seg.topOffsetY ?? clip.settings.topOffsetY ?? 0);
      const botOff = Math.round(seg.bottomOffsetY ?? clip.settings.bottomOffsetY ?? 0);
      const resolved = resolveEffectiveFramingMode({
        requestedMode: seg.mode,
        topFocusX: rawTopX,
        bottomFocusX: rawBotX,
        topOffsetY: topOff,
        bottomOffsetY: botOff,
        detectedSpeakerCount: seg.detectedSpeakerCount ?? clip.settings.detectedSpeakerCount,
        splitForced: seg.splitForced ?? clip.settings.splitForced,
      });
      const sep =
        resolved.mode === 'split'
          ? clampSplitPaneSeparation(rawTopX, rawBotX, topOff, botOff)
          : { topFocusX: rawTopX, bottomFocusX: rawBotX };
      return {
        startSec: roundSeconds(Math.max(0, seg.startSec - clipStart)),
        endSec: roundSeconds(Math.max(0.05, seg.endSec - clipStart)),
        mode: resolved.mode,
        focusX: Math.round(seg.focusX),
        topFocusX: sep.topFocusX,
        bottomFocusX: sep.bottomFocusX,
        offsetY: Math.round(seg.offsetY ?? clip.settings.offsetY ?? 0),
        topOffsetY: topOff,
        bottomOffsetY: botOff,
        zoom: Number((seg.zoom ?? clip.settings.zoom ?? 1).toFixed(2)),
        topZoom: Number((seg.topZoom ?? clip.settings.topZoom ?? 1).toFixed(2)),
        bottomZoom: Number((seg.bottomZoom ?? clip.settings.bottomZoom ?? 1).toFixed(2)),
        punchInZoom: Boolean(seg.punchInZoom ?? clip.settings.punchInZoom),
        splitDivider: seg.splitDivider ?? clip.settings.splitDivider ?? true,
        splitGapPx: seg.splitGapPx ?? clip.settings.splitGapPx ?? (resolved.mode === 'split' ? 4 : 0),
        cinemaVignette: Boolean(seg.cinemaVignette ?? clip.settings.cinemaVignette),
        ...(seg.confidence !== undefined ? { confidence: Number(seg.confidence.toFixed(2)) } : {}),
        ...(seg.detectedSpeakerCount !== undefined
          ? { detectedSpeakerCount: seg.detectedSpeakerCount }
          : {}),
        ...(seg.splitForced !== undefined ? { splitForced: seg.splitForced } : {}),
        ...(seg.isSceneCut ? { isSceneCut: true } : {}),
        ...(seg.shotType ? { shotType: seg.shotType } : {}),
      };
    });

  const rawTopX = clip.settings.topFocusX ?? 25;
  const rawBotX = clip.settings.bottomFocusX ?? 75;
  const resolvedTop = resolveEffectiveFramingMode({
    requestedMode: keyframes[0]?.mode ?? clip.settings.framingMode,
    topFocusX: keyframes[0]?.topFocusX ?? rawTopX,
    bottomFocusX: keyframes[0]?.bottomFocusX ?? rawBotX,
    topOffsetY: clip.settings.topOffsetY ?? 0,
    bottomOffsetY: clip.settings.bottomOffsetY ?? 0,
    detectedSpeakerCount: clip.settings.detectedSpeakerCount,
    splitForced: clip.settings.splitForced,
  });
  const topSep =
    resolvedTop.mode === 'split'
      ? clampSplitPaneSeparation(
          keyframes[0]?.topFocusX ?? rawTopX,
          keyframes[0]?.bottomFocusX ?? rawBotX,
          clip.settings.topOffsetY ?? 0,
          clip.settings.bottomOffsetY ?? 0
        )
      : { topFocusX: keyframes[0]?.topFocusX ?? rawTopX, bottomFocusX: keyframes[0]?.bottomFocusX ?? rawBotX };

  const framing: ManifestFraming = {
    mode: resolvedTop.mode,
    offsetY: clip.settings.offsetY ?? 0,
    topOffsetY: clip.settings.topOffsetY ?? 0,
    bottomOffsetY: clip.settings.bottomOffsetY ?? 0,
    zoom: Number((clip.settings.zoom ?? 1).toFixed(2)),
    topZoom: Number((clip.settings.topZoom ?? 1).toFixed(2)),
    bottomZoom: Number((clip.settings.bottomZoom ?? 1).toFixed(2)),
    punchInZoom: Boolean(clip.settings.punchInZoom),
    beatSyncPunchIn: Boolean(clip.settings.beatSyncPunchIn),
    splitDivider: clip.settings.splitDivider ?? true,
    splitGapPx: clip.settings.splitGapPx ?? (resolvedTop.mode === 'split' ? 4 : 0),
    cinemaVignette: Boolean(clip.settings.cinemaVignette),
    headroomPct: clampHeadroomPct(clip.settings.headroomPct),
    ...(clip.settings.detectedSpeakerCount !== undefined
      ? { detectedSpeakerCount: clip.settings.detectedSpeakerCount }
      : {}),
    ...(clip.settings.splitForced !== undefined ? { splitForced: clip.settings.splitForced } : {}),
    easingMode: clip.settings.cueTransitionMode ?? 'step',
    speakerHoldSec: clip.settings.speakerHoldSec ?? 1.8,
    lowConfidenceFallback: clip.settings.lowConfidenceFallback ?? 'hold',
    safeZone: clip.settings.safeZonePreset ?? 'off',
    aspectRatio: clip.settings.aspectRatio,
    resolution: clip.settings.resolution,
    quality: clip.settings.quality,
    format: clip.settings.format,
    focusX: clip.settings.focusX,
    topFocusX: topSep.topFocusX,
    bottomFocusX: topSep.bottomFocusX,
    stripSourceBars: Boolean(clip.settings.stripSourceBars),
    sourceCropRect: clip.settings.sourceCropRect ?? null,
    loudnessNormalize: clip.settings.loudnessNormalize ?? false,
    lutPreset: clip.settings.lutPreset ?? 'none',
    encoderPreference: clip.settings.encoderPreference ?? 'auto',
    ...(keyframes.length > 0 ? { keyframes } : {}),
  };

  const shotPlan = buildShotPlanFromClip(clip);

  return {
    version: 1,
    clipId: clip.id,
    title: clip.title,
    fps: STANDARD_EXPORT_FPS,
    audioHz: STANDARD_AUDIO_HZ,
    totalDurationSec,
    burnCaptions: Boolean(clip.burnCaptions && captions.length > 0),
    segments,
    captions,
    captionStyle,
    framing,
    shotPlan,
    ...(clip.brandKitId ? { brandKitId: clip.brandKitId } : {}),
  };
}

/**
 * Generates a deterministic idempotency key for a clip manifest so retries
 * never trigger duplicate cloud or local exports.
 */
export function buildManifestIdempotencyKey(
  manifest: ClipManifest,
  sourceFingerprint: string
): string {
  const segSig = manifest.segments
    .map((s) => `${s.kind[0]}:${s.startSec.toFixed(1)}-${s.endSec.toFixed(1)}:${s.audioMode[0]}`)
    .join('|');
  const kfSig = (manifest.framing.keyframes ?? [])
    .map(
      (k) =>
        `${k.startSec.toFixed(1)}-${k.endSec.toFixed(1)}:${k.mode[0]}:${k.focusX}:${k.zoom}:${k.punchInZoom ? 1 : 0}:${k.cinemaVignette ? 1 : 0}:${k.isSceneCut ? 1 : 0}`
    )
    .join('|');
  const capSig = manifest.burnCaptions ? `${manifest.captions.length}` : '0';
  const sp = manifest.shotPlan;
  const revPart = sp ? `r${sp.renderRevision}:ko${sp.keepOverride ? 1 : 0}:${sp.shots.length}` : 'r1';
  const raw = `${sourceFingerprint}:${manifest.clipId}:${revPart}:${manifest.framing.aspectRatio}:${manifest.framing.mode}:${manifest.framing.offsetY}:${manifest.framing.easingMode ?? 'step'}:${manifest.framing.speakerHoldSec ?? 1.8}:${manifest.framing.lowConfidenceFallback ?? 'hold'}:${manifest.framing.splitGapPx ?? 0}:${manifest.framing.lutPreset ?? 'none'}:${manifest.framing.loudnessNormalize ? 1 : 0}:${manifest.framing.encoderPreference ?? 'auto'}:${capSig}:${segSig}:${kfSig}`;
  // Lightweight FNV-1a 32-bit hash for compact header/payload keys.
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `mf_${manifest.clipId}_${(hash >>> 0).toString(16)}`;
}
