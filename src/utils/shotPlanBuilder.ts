import type { ShotPlan, ShotPlanEntry, ShotPlanLayout } from '../types/manifest';
import type { GeneratedClip } from '../types/studio';
import {
  clampCropFocusXWithSafeMargin,
  clampGapPx,
  clampSpeakerHoldSec,
  clampSplitPaneSeparation,
  clampZoom,
  FramingMode,
  resolveEffectiveFramingMode,
} from './exportPresets';
import { roundSeconds } from './time';

export function mapFramingModeToShotLayout(
  mode: FramingMode,
  options?: { topOffsetY?: number; bottomOffsetY?: number; topZoom?: number; bottomZoom?: number }
): ShotPlanLayout {
  if (mode === 'split') {
    const tOff = options?.topOffsetY ?? 0;
    const bOff = options?.bottomOffsetY ?? 0;
    const tZ = options?.topZoom ?? 1;
    const bZ = options?.bottomZoom ?? 1;
    if ((tOff <= -10 && bOff >= 10) || Math.abs(tZ - bZ) >= 0.08) {
      return 'screen_plus_face';
    }
    return 'two_up';
  }
  if (mode === 'blur-fit' || mode === 'letterbox') {
    return 'blur_fit';
  }
  return 'solo_track';
}

/**
 * Builds the versioned ShotPlan sent to BullMQ / cloud workers so server-side
 * FFmpeg rendering uses the exact same revision, keepOverride flag, and manual
 * shot layout overrides as ClipCut's live preview and local export.
 */
export function buildShotPlanFromClip(
  clip: GeneratedClip,
  explicitRenderRevision?: number
): ShotPlan {
  const s = clip.settings;
  const clipStart = clip.startSec;
  const clipDur = Math.max(0.1, roundSeconds(clip.endSec - clip.startSec));
  const renderRevision = Math.max(
    1,
    Math.floor(explicitRenderRevision ?? clip.renderRevision ?? 1)
  );
  const keepOverride = Boolean(clip.hasStyleOverride);
  const rawSegments = [...(s.framingSegments ?? [])].sort((a, b) => a.startSec - b.startSec);

  const shots: ShotPlanEntry[] =
    rawSegments.length > 0
      ? rawSegments
          .map((seg, idx): ShotPlanEntry | null => {
            const relStart = roundSeconds(Math.max(0, Math.min(clipDur, seg.startSec - clipStart)));
            const relEnd = roundSeconds(Math.max(0, Math.min(clipDur, seg.endSec - clipStart)));
            if (relEnd - relStart < 0.04) return null;

            const rawTopX = Math.round(seg.topFocusX ?? s.topFocusX ?? 25);
            const rawBotX = Math.round(seg.bottomFocusX ?? s.bottomFocusX ?? 75);
            const topOffsetY = Math.round(seg.topOffsetY ?? s.topOffsetY ?? 0);
            const bottomOffsetY = Math.round(seg.bottomOffsetY ?? s.bottomOffsetY ?? 0);
            const topZoom = Number(clampZoom(seg.topZoom ?? s.topZoom).toFixed(2));
            const bottomZoom = Number(clampZoom(seg.bottomZoom ?? s.bottomZoom).toFixed(2));
            const resolved = resolveEffectiveFramingMode({
              requestedMode: seg.mode,
              topFocusX: rawTopX,
              bottomFocusX: rawBotX,
              topOffsetY,
              bottomOffsetY,
              detectedSpeakerCount: seg.detectedSpeakerCount ?? s.detectedSpeakerCount,
              splitForced: seg.splitForced ?? s.splitForced,
            });
            const sep =
              resolved.mode === 'split'
                ? clampSplitPaneSeparation(rawTopX, rawBotX, topOffsetY, bottomOffsetY)
                : { topFocusX: rawTopX, bottomFocusX: rawBotX };
            const focusX =
              resolved.mode === 'crop' && s.aspectRatio !== 'original'
                ? clampCropFocusXWithSafeMargin(seg.focusX)
                : Math.round(Math.max(0, Math.min(100, seg.focusX)));
            const layout = mapFramingModeToShotLayout(resolved.mode, {
              topOffsetY,
              bottomOffsetY,
              topZoom,
              bottomZoom,
            });

            return {
              id: seg.id || `shot-${idx + 1}`,
              startSec: relStart,
              endSec: relEnd,
              layout,
              shotType:
                seg.shotType ??
                (layout === 'two_up'
                  ? 'two_person'
                  : layout === 'screen_plus_face'
                    ? 'slides_or_chart'
                    : layout === 'blur_fit'
                      ? 'no_face_broll'
                      : 'talking_head'),
              focusX,
              topFocusX: sep.topFocusX,
              bottomFocusX: sep.bottomFocusX,
              offsetY: Math.round(seg.offsetY ?? s.offsetY ?? 0),
              topOffsetY,
              bottomOffsetY,
              zoom: Number(clampZoom(seg.zoom ?? s.zoom).toFixed(2)),
              topZoom,
              bottomZoom,
              punchInZoom: Boolean(seg.punchInZoom ?? s.punchInZoom),
              splitDivider: seg.splitDivider ?? s.splitDivider ?? true,
              splitGapPx: clampGapPx(
                seg.splitGapPx ?? s.splitGapPx ?? (resolved.mode === 'split' ? 4 : 0)
              ),
              cinemaVignette: Boolean(seg.cinemaVignette ?? s.cinemaVignette),
              ...(seg.isSceneCut ? { isSceneCut: true } : {}),
              ...(keepOverride || seg.splitForced ? { isManualOverride: true } : {}),
              ...(seg.confidence !== undefined
                ? { confidence: Number(seg.confidence.toFixed(2)) }
                : {}),
              ...(seg.detectedSpeakerCount !== undefined
                ? { detectedSpeakerCount: seg.detectedSpeakerCount }
                : {}),
            };
          })
          .filter((entry): entry is ShotPlanEntry => entry !== null)
      : [];

  if (shots.length === 0) {
    const rawTopX = Math.round(s.topFocusX ?? 25);
    const rawBotX = Math.round(s.bottomFocusX ?? 75);
    const topOffsetY = Math.round(s.topOffsetY ?? 0);
    const bottomOffsetY = Math.round(s.bottomOffsetY ?? 0);
    const topZoom = Number(clampZoom(s.topZoom).toFixed(2));
    const bottomZoom = Number(clampZoom(s.bottomZoom).toFixed(2));
    const resolved = resolveEffectiveFramingMode({
      requestedMode: s.framingMode,
      topFocusX: rawTopX,
      bottomFocusX: rawBotX,
      topOffsetY,
      bottomOffsetY,
      detectedSpeakerCount: s.detectedSpeakerCount,
      splitForced: s.splitForced,
    });
    const sep =
      resolved.mode === 'split'
        ? clampSplitPaneSeparation(rawTopX, rawBotX, topOffsetY, bottomOffsetY)
        : { topFocusX: rawTopX, bottomFocusX: rawBotX };
    const focusX =
      resolved.mode === 'crop' && s.aspectRatio !== 'original'
        ? clampCropFocusXWithSafeMargin(s.focusX)
        : Math.round(Math.max(0, Math.min(100, s.focusX)));
    shots.push({
      id: 'shot-1',
      startSec: 0,
      endSec: clipDur,
      layout: mapFramingModeToShotLayout(resolved.mode, {
        topOffsetY,
        bottomOffsetY,
        topZoom,
        bottomZoom,
      }),
      focusX,
      topFocusX: sep.topFocusX,
      bottomFocusX: sep.bottomFocusX,
      offsetY: Math.round(s.offsetY ?? 0),
      topOffsetY,
      bottomOffsetY,
      zoom: Number(clampZoom(s.zoom).toFixed(2)),
      topZoom,
      bottomZoom,
      punchInZoom: Boolean(s.punchInZoom),
      splitDivider: s.splitDivider ?? true,
      splitGapPx: clampGapPx(s.splitGapPx ?? (resolved.mode === 'split' ? 4 : 0)),
      cinemaVignette: Boolean(s.cinemaVignette),
      ...(keepOverride || s.splitForced ? { isManualOverride: true } : {}),
    });
  } else {
    shots[0].startSec = 0;
    for (let i = 1; i < shots.length; i++) {
      shots[i].startSec = shots[i - 1].endSec;
      if (shots[i].endSec < shots[i].startSec + 0.04) {
        shots[i].endSec = roundSeconds(Math.min(clipDur, shots[i].startSec + 0.04));
      }
    }
    shots[shots.length - 1].endSec = Math.max(shots[shots.length - 1].startSec + 0.04, clipDur);
  }

  return {
    version: 1,
    clipId: clip.id,
    renderRevision,
    keepOverride,
    easingMode: s.cueTransitionMode ?? 'step',
    speakerHoldSec: clampSpeakerHoldSec(s.speakerHoldSec),
    lowConfidenceFallback: s.lowConfidenceFallback ?? 'hold',
    shots,
  };
}
