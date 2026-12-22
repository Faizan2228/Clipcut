import { z } from 'zod';
import {
  ShotPlanEntrySchema,
  ShotPlanLayoutSchema,
  type ValidatedClipManifest,
  type ValidatedShotPlan,
  type ValidatedShotPlanEntry,
} from './manifest.js';

export type ShotContentType =
  | 'talking_head'
  | 'two_person'
  | 'slides_or_chart'
  | 'no_face_broll'
  | 'glitch_intro';

export type ShotAnalyzerBackend = 'sidecar' | 'heuristic';

export const SidecarShotSchema = z.object({
  startSec: z.number().finite().min(0),
  endSec: z.number().finite().positive(),
  shotType: z.enum([
    'talking_head',
    'two_person',
    'slides_or_chart',
    'no_face_broll',
    'glitch_intro',
  ]),
  isSceneCut: z.boolean().optional(),
  speakerCount: z.number().int().min(0).max(8).optional(),
  activeSpeakerFocusX: z.number().finite().min(0).max(100).optional(),
  speakerBoxes: z
    .array(
      z.object({
        centerX: z.number().finite().min(0).max(100),
        confidence: z.number().finite().min(0).max(1),
        isSpeaking: z.boolean().optional(),
      })
    )
    .max(8)
    .optional(),
  confidence: z.number().finite().min(0).max(1).optional(),
  saliencyFocusX: z.number().finite().min(0).max(100).optional(),
  introBadFlags: z.array(z.enum(['dark', 'flat', 'glitch', 'static'])).optional(),
});

export const SidecarAnalysisResponseSchema = z.object({
  analyzer: z.string().max(120).optional(),
  sceneCutsSec: z.array(z.number().finite().min(0)).max(200).optional(),
  shots: z.array(SidecarShotSchema).max(200),
});

export interface ShotIntelligenceResult {
  backend: ShotAnalyzerBackend;
  analyzerName: string;
  shotPlan: ValidatedShotPlan;
  sceneCutCount: number;
  routedCount: number;
  preservedManualCount: number;
  introFlagged: boolean;
  recommendedIntroTrimSec: number;
  notes: string[];
}

function clampSafeFocusX(val: number, marginPct = 10): number {
  const safe = Number.isFinite(val) ? val : 50;
  return Math.round(Math.max(marginPct, Math.min(100 - marginPct, safe)));
}

/**
 * Routes a classified shot to the studio-grade ShotPlanLayout according to content type:
 * - talking_head -> solo_track (speaker-locked with 10% safe margin & Hold hysteresis)
 * - two_person -> two_up (clean dual-pane split when >= 2 speakers exist)
 * - slides_or_chart -> screen_plus_face when a speaker is present, else blur_fit
 * - no_face_broll / glitch_intro -> blur_fit
 */
export function routeLayoutForShotType(
  shotType: ShotContentType,
  speakerCount = 1
): z.infer<typeof ShotPlanLayoutSchema> {
  if (shotType === 'two_person' && speakerCount >= 2) return 'two_up';
  if (shotType === 'slides_or_chart') return speakerCount >= 1 ? 'screen_plus_face' : 'blur_fit';
  if (shotType === 'no_face_broll' || shotType === 'glitch_intro') return 'blur_fit';
  return 'solo_track';
}

/**
 * Enforces hard scene-cut resets and safe margins across a ShotPlan without
 * ever mutating shots protected by keepOverride / isManualOverride.
 */
export function enforceHardSceneCutAndSafeMargins(
  shotPlan: ValidatedShotPlan
): ValidatedShotPlan {
  const sorted = [...shotPlan.shots].sort((a, b) => a.startSec - b.startSec);
  const nextShots: ValidatedShotPlanEntry[] = sorted.map((shot, idx) => {
    const manual = Boolean(shotPlan.keepOverride || shot.isManualOverride);
    const prev = idx > 0 ? sorted[idx - 1] : null;
    const layoutJump = prev ? prev.layout !== shot.layout : false;
    const largeFocusJump = prev ? Math.abs(prev.focusX - shot.focusX) >= 18 : false;
    const shouldMarkSceneCut = Boolean(shot.isSceneCut || layoutJump || largeFocusJump);

    if (manual) {
      return {
        ...shot,
        ...(shouldMarkSceneCut ? { isSceneCut: true } : {}),
      };
    }

    const safeFocus =
      shot.layout === 'solo_track' ? clampSafeFocusX(shot.focusX, 10) : shot.focusX;
    const safeBotFocus =
      shot.layout === 'screen_plus_face'
        ? clampSafeFocusX(shot.bottomFocusX, 10)
        : shot.bottomFocusX;

    return {
      ...shot,
      focusX: safeFocus,
      bottomFocusX: safeBotFocus,
      ...(shouldMarkSceneCut ? { isSceneCut: true } : {}),
    };
  });

  // Ensure monotonic non-overlapping boundaries.
  for (let i = 1; i < nextShots.length; i++) {
    nextShots[i].startSec = nextShots[i - 1].endSec;
    if (nextShots[i].endSec < nextShots[i].startSec + 0.04) {
      nextShots[i].endSec = Number((nextShots[i].startSec + 0.04).toFixed(2));
    }
  }

  return {
    ...shotPlan,
    shots: nextShots,
  };
}

/**
 * Deterministic local heuristic classifier used when no Python sidecar
 * (PySceneDetect / TalkNet-ASD / PyAutoFlip) is configured or reachable.
 */
function runHeuristicShotIntelligence(
  shotPlan: ValidatedShotPlan,
  manifest: ValidatedClipManifest
): ShotIntelligenceResult {
  const notes: string[] = [];
  let routedCount = 0;
  let preservedManualCount = 0;
  let introFlagged = false;
  let recommendedIntroTrimSec = 0;

  if (shotPlan.keepOverride) {
    preservedManualCount = shotPlan.shots.length;
    const hardened = enforceHardSceneCutAndSafeMargins(shotPlan);
    notes.push('keepOverride=true — preserved all manual shot overrides verbatim.');
    return {
      backend: 'heuristic',
      analyzerName: 'clipcut-heuristic-v1',
      shotPlan: hardened,
      sceneCutCount: hardened.shots.filter((s) => s.isSceneCut).length,
      routedCount: 0,
      preservedManualCount,
      introFlagged: false,
      recommendedIntroTrimSec: 0,
      notes,
    };
  }

  const nextShots: ValidatedShotPlanEntry[] = shotPlan.shots.map((shot, idx) => {
    if (shot.isManualOverride) {
      preservedManualCount++;
      return shot;
    }

    const conf = shot.confidence;
    let nextLayout = shot.layout;
    let shotType: ShotContentType = shot.shotType ?? 'talking_head';
    let focusX = shot.focusX;
    let offsetY = shot.offsetY;

    // Low-confidence / no-face fallback routing prevents parking on shoulders.
    if (conf !== undefined && conf < 0.32) {
      shotType = shot.layout === 'screen_plus_face' ? 'slides_or_chart' : 'no_face_broll';
      if (shotPlan.lowConfidenceFallback === 'blur-fit') {
        nextLayout = 'blur_fit';
        routedCount++;
        notes.push(`Shot ${shot.id}: low confidence (${Math.round(conf * 100)}%) routed to blur_fit.`);
      } else {
        const prevValid = idx > 0 ? shotPlan.shots[idx - 1] : null;
        if (prevValid && (prevValid.confidence === undefined || prevValid.confidence >= 0.4)) {
          focusX = prevValid.focusX;
          offsetY = prevValid.offsetY;
          notes.push(`Shot ${shot.id}: held previous valid speaker crop to avoid shoulder drift.`);
        }
      }
    } else if (shot.layout === 'two_up') {
      shotType = 'two_person';
    } else if (shot.layout === 'screen_plus_face') {
      shotType = 'slides_or_chart';
    } else if (shot.layout === 'blur_fit') {
      shotType = 'no_face_broll';
    } else {
      shotType = 'talking_head';
    }

    if (idx === 0 && shotType === 'glitch_intro') {
      introFlagged = true;
      recommendedIntroTrimSec = Math.min(2.0, Math.max(0.2, shot.endSec - shot.startSec));
    }

    // Clamp crop window cleanly for non-manual shots.
    if (nextLayout === 'solo_track') {
      focusX = clampSafeFocusX(focusX, 10);
    }

    return {
      ...shot,
      layout: nextLayout,
      shotType,
      focusX,
      offsetY,
    };
  });

  // Back-fill frame 0 crop from the first confident shot if shot 0 had low confidence.
  const firstConfident = nextShots.find(
    (s) => s.confidence === undefined || s.confidence >= 0.45
  );
  if (
    firstConfident &&
    nextShots[0] &&
    !nextShots[0].isManualOverride &&
    nextShots[0].confidence !== undefined &&
    nextShots[0].confidence < 0.35 &&
    firstConfident.id !== nextShots[0].id
  ) {
    nextShots[0] = {
      ...nextShots[0],
      focusX: firstConfident.focusX,
      offsetY: firstConfident.offsetY,
    };
    notes.push('Initialized frame-0 crop from first confident speaker detection.');
  }

  const hardened = enforceHardSceneCutAndSafeMargins({
    ...shotPlan,
    speakerHoldSec: Math.max(0.6, Math.min(4.0, shotPlan.speakerHoldSec || 1.8)),
    shots: nextShots,
  });

  void manifest;
  return {
    backend: 'heuristic',
    analyzerName: 'clipcut-heuristic-v1',
    shotPlan: hardened,
    sceneCutCount: hardened.shots.filter((s) => s.isSceneCut).length,
    routedCount,
    preservedManualCount,
    introFlagged,
    recommendedIntroTrimSec,
    notes,
  };
}

/**
 * Pluggable shot-classification & active-speaker scoring stage.
 * Calls SHOT_INTEL_SIDECAR_URL (PySceneDetect + TalkNet-ASD + PyAutoFlip/saliency)
 * when configured, and falls back deterministically to local heuristics when unavailable
 * or when keepOverride is true.
 */
export async function analyzeShotIntelligence(params: {
  sourceKey: string;
  trimStartSec: number;
  trimDurationSec: number;
  manifest: ValidatedClipManifest;
  shotPlan: ValidatedShotPlan;
  signal?: AbortSignal;
}): Promise<ShotIntelligenceResult> {
  const { sourceKey, trimStartSec, trimDurationSec, manifest, shotPlan, signal } = params;

  // Never override user-locked manual shots via sidecar analysis.
  if (shotPlan.keepOverride) {
    return runHeuristicShotIntelligence(shotPlan, manifest);
  }

  const sidecarUrl = process.env.SHOT_INTEL_SIDECAR_URL?.trim();
  const sidecarToken = process.env.SHOT_INTEL_SIDECAR_TOKEN?.trim();

  if (sidecarUrl) {
    try {
      const parsedUrl = new URL('/v1/analyze', sidecarUrl);
      if (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15_000);
        const onOuterAbort = () => controller.abort();
        signal?.addEventListener('abort', onOuterAbort, { once: true });

        try {
          const res = await fetch(parsedUrl.toString(), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(sidecarToken ? { Authorization: `Bearer ${sidecarToken}` } : {}),
            },
            body: JSON.stringify({
              sourceKey,
              clipId: manifest.clipId,
              trimStartSec,
              trimDurationSec,
              aspectRatio: manifest.framing.aspectRatio,
              speakerHoldSec: shotPlan.speakerHoldSec,
              lowConfidenceFallback: shotPlan.lowConfidenceFallback,
              detectors: ['pyscenedetect', 'talknet-asd', 'pyautoflip-saliency'],
            }),
            signal: controller.signal,
          });

          if (res.ok) {
            const rawJson = await res.json();
            const parsed = SidecarAnalysisResponseSchema.safeParse(rawJson);
            if (parsed.success && parsed.data.shots.length > 0) {
              let introFlagged = false;
              let recommendedIntroTrimSec = 0;

              const sidecarShots = parsed.data.shots
                .filter((s) => s.endSec > s.startSec + 0.04)
                .map((s, idx): ValidatedShotPlanEntry => {
                  const speaking =
                    s.speakerBoxes?.find((b) => b.isSpeaking) ??
                    s.speakerBoxes?.[0];
                  const focusRaw =
                    s.activeSpeakerFocusX ?? speaking?.centerX ?? s.saliencyFocusX ?? 50;
                  const speakerCount = s.speakerCount ?? s.speakerBoxes?.length ?? 0;
                  const layout = routeLayoutForShotType(s.shotType, speakerCount);
                  if (idx === 0 && s.shotType === 'glitch_intro') {
                    introFlagged = true;
                    recommendedIntroTrimSec = Math.min(2.0, s.endSec - s.startSec);
                  }
                  const entry = {
                    id: `sc-shot-${idx + 1}`,
                    startSec: Math.max(0, s.startSec),
                    endSec: Math.min(trimDurationSec, s.endSec),
                    layout,
                    shotType: s.shotType,
                    focusX: clampSafeFocusX(focusRaw, 10),
                    topFocusX: s.speakerBoxes?.[0]?.centerX ?? 25,
                    bottomFocusX: s.speakerBoxes?.[1]?.centerX ?? 75,
                    offsetY: 0,
                    topOffsetY: layout === 'screen_plus_face' ? -12 : -6,
                    bottomOffsetY: layout === 'screen_plus_face' ? 12 : -6,
                    zoom: 1,
                    topZoom: layout === 'screen_plus_face' ? 1 : 1.04,
                    bottomZoom: layout === 'screen_plus_face' ? 1.12 : 1.04,
                    punchInZoom: layout === 'solo_track' && idx === 0,
                    splitDivider: true,
                    splitGapPx: layout === 'two_up' || layout === 'screen_plus_face' ? 4 : 0,
                    cinemaVignette: layout === 'blur_fit',
                    isSceneCut: Boolean(s.isSceneCut || idx > 0),
                    isManualOverride: false,
                    ...(s.confidence !== undefined ? { confidence: s.confidence } : {}),
                    ...(speakerCount > 0 ? { detectedSpeakerCount: speakerCount } : {}),
                  };
                  return ShotPlanEntrySchema.parse(entry);
                })
                .filter((s) => s.endSec > s.startSec + 0.04);

              if (sidecarShots.length > 0) {
                const hardened = enforceHardSceneCutAndSafeMargins({
                  ...shotPlan,
                  shots: sidecarShots,
                });
                return {
                  backend: 'sidecar',
                  analyzerName: parsed.data.analyzer || 'pyscenedetect+talknet-asd+pyautoflip',
                  shotPlan: hardened,
                  sceneCutCount:
                    parsed.data.sceneCutsSec?.length ??
                    hardened.shots.filter((s) => s.isSceneCut).length,
                  routedCount: hardened.shots.length,
                  preservedManualCount: 0,
                  introFlagged,
                  recommendedIntroTrimSec,
                  notes: [
                    `Sidecar analyzed ${hardened.shots.length} shot(s) via ${parsed.data.analyzer || 'sidecar'}.`,
                  ],
                };
              }
            }
          }
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onOuterAbort);
        }
      }
    } catch {
      // Gracefully fall back to deterministic local heuristic classifier.
    }
  }

  return runHeuristicShotIntelligence(shotPlan, manifest);
}
