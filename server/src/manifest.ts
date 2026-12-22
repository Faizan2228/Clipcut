import { z } from 'zod';

export const PrivacyModeSchema = z.enum(['local-only', 'ephemeral-cloud', 'local-helper']);

export const FramingModeSchema = z.enum(['crop', 'blur-fit', 'letterbox', 'split']);

export const CaptionWordSchema = z.object({
  word: z.string().min(1).max(120),
  startSec: z.number().finite().min(0),
  endSec: z.number().finite().min(0),
});

export const ShotContentTypeSchema = z.enum([
  'talking_head',
  'two_person',
  'slides_or_chart',
  'no_face_broll',
  'glitch_intro',
]);

export const LutPresetSchema = z.enum([
  'none',
  'warm-cinema',
  'cool-studio',
  'crisp-podcast',
  'high-contrast',
]);

export const EncoderPreferenceSchema = z.enum(['auto', 'nvenc', 'libx264']);

export const ManifestCaptionSchema = z.object({
  startSec: z.number().finite().min(0),
  endSec: z.number().finite().min(0),
  text: z.string().max(1000),
  position: z.enum(['top', 'center', 'below-video', 'bottom']).optional(),
  speakerId: z.number().int().min(0).max(8).optional(),
  speakerLabel: z.string().max(48).optional(),
  words: z.array(CaptionWordSchema).max(400).optional(),
});

export const ManifestSegmentSchema = z.object({
  kind: z.enum(['main', 'image_cutaway', 'video_cutaway']),
  startSec: z.number().finite().min(0),
  endSec: z.number().finite().min(0),
  durationSec: z.number().finite().positive().max(3600),
  audioMode: z.enum(['original', 'cutaway', 'silence']),
  assetKey: z.string().max(512).optional(),
  label: z.string().max(240).optional(),
  framingMode: FramingModeSchema.optional(),
  focusX: z.number().finite().min(0).max(100).optional(),
  topFocusX: z.number().finite().min(0).max(100).optional(),
  bottomFocusX: z.number().finite().min(0).max(100).optional(),
  offsetY: z.number().finite().min(-100).max(100).optional(),
});

export const ShotPlanLayoutSchema = z.enum([
  'solo_track',
  'two_up',
  'blur_fit',
  'screen_plus_face',
]);

export const ShotPlanEntrySchema = z.object({
  id: z.string().min(1).max(160),
  startSec: z.number().finite().min(0),
  endSec: z.number().finite().positive().max(3600),
  layout: ShotPlanLayoutSchema,
  shotType: ShotContentTypeSchema.optional(),
  focusX: z.number().finite().min(0).max(100),
  topFocusX: z.number().finite().min(0).max(100).default(25),
  bottomFocusX: z.number().finite().min(0).max(100).default(75),
  offsetY: z.number().finite().min(-100).max(100).default(0),
  topOffsetY: z.number().finite().min(-100).max(100).default(0),
  bottomOffsetY: z.number().finite().min(-100).max(100).default(0),
  zoom: z.number().finite().min(1).max(1.35).default(1),
  topZoom: z.number().finite().min(1).max(1.35).default(1),
  bottomZoom: z.number().finite().min(1).max(1.35).default(1),
  punchInZoom: z.boolean().default(false),
  splitDivider: z.boolean().default(true),
  splitGapPx: z.number().int().min(0).max(12).default(0),
  cinemaVignette: z.boolean().default(false),
  isSceneCut: z.boolean().optional(),
  isManualOverride: z.boolean().optional(),
  confidence: z.number().finite().min(0).max(1).optional(),
  detectedSpeakerCount: z.number().int().min(0).max(8).optional(),
});

export const ShotPlanSchema = z.object({
  version: z.literal(1),
  clipId: z.string().min(1).max(160).regex(/^[a-zA-Z0-9._-]+$/),
  renderRevision: z.number().int().positive().max(1_000_000),
  keepOverride: z.boolean(),
  easingMode: z.enum(['smooth', 'step', 'ease-in-out']).default('step'),
  speakerHoldSec: z.number().finite().min(0.6).max(4).default(1.8),
  lowConfidenceFallback: z.enum(['hold', 'blur-fit']).default('hold'),
  shots: z.array(ShotPlanEntrySchema).min(1).max(200),
});

export const ClipManifestSchema = z.object({
  version: z.literal(1),
  clipId: z.string().min(1).max(160).regex(/^[a-zA-Z0-9._-]+$/),
  title: z.string().max(240),
  fps: z.literal(30),
  audioHz: z.literal(48000),
  totalDurationSec: z.number().finite().positive().max(3600),
  burnCaptions: z.boolean(),
  segments: z.array(ManifestSegmentSchema).min(1).max(120),
  captions: z.array(ManifestCaptionSchema).max(1000),
  captionStyle: z
    .object({
      preset: z.enum([
        'clean-box',
        'minimal-outline',
        'podcast-subtitle',
        'highlight-word',
        'lower-third',
        'karaoke',
      ]),
      displayMode: z.enum(['line', 'chunked', 'word-pop']),
      fontSizePreset: z.enum(['sm', 'md', 'lg', 'xl']),
      fontSizeScale: z.number().finite().min(0.5).max(2),
      fontFamily: z.enum(['inter', 'poppins', 'georgia', 'mono']),
      textCase: z.enum(['sentence', 'title', 'upper']),
      yPosition: z.enum(['top', 'center', 'below-video', 'bottom']),
      pillBackdrop: z.boolean().optional(),
      speakerColorCoding: z.boolean().optional(),
      wordEmphasis: z.boolean().optional(),
    })
    .optional(),
  framing: z.object({
    mode: FramingModeSchema,
    offsetY: z.number().finite().min(-100).max(100),
    safeZone: z.enum(['off', 'tiktok', 'reels', 'shorts']),
    aspectRatio: z.enum(['original', '9:16', '4:5', '1:1']),
    resolution: z.enum(['original', '1080p', '720p', '480p', '360p']),
    quality: z.enum(['high', 'balanced', 'medium', 'small', 'low']),
    format: z.enum(['mp4', 'webm', 'mov', 'mkv']),
    focusX: z.number().finite().min(0).max(100),
    topFocusX: z.number().finite().min(0).max(100),
    bottomFocusX: z.number().finite().min(0).max(100),
    stripSourceBars: z.boolean(),
    beatSyncPunchIn: z.boolean().optional(),
    loudnessNormalize: z.boolean().optional(),
    lutPreset: LutPresetSchema.optional(),
    encoderPreference: EncoderPreferenceSchema.optional(),
    sourceCropRect: z
      .object({
        x: z.number().int().min(0),
        y: z.number().int().min(0),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
      })
      .nullable(),
  }),
  shotPlan: ShotPlanSchema.optional(),
  audioCacheKey: z.string().max(240).optional(),
  brandKitId: z.string().max(120).optional(),
});

export type ShotPlanLayout = z.infer<typeof ShotPlanLayoutSchema>;
export type ValidatedShotPlanEntry = z.infer<typeof ShotPlanEntrySchema>;
export type ValidatedShotPlan = z.infer<typeof ShotPlanSchema>;
export type ValidatedClipManifest = z.infer<typeof ClipManifestSchema>;

/**
 * Builds the canonical versioned output key `${clipId}/rev-${renderRevision}.mp4`
 * and rejects any path traversal characters.
 */
export function buildSafeRevisionOutputKey(clipId: string, renderRevision: number): string {
  const safeClipId = clipId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  if (!safeClipId || safeClipId === '.' || safeClipId === '..') {
    throw new Error('Invalid clipId for output key');
  }
  const safeRev = Math.max(1, Math.floor(Number.isFinite(renderRevision) ? renderRevision : 1));
  return validateSafeObjectKey(`${safeClipId}/rev-${safeRev}.mp4`, `${safeClipId}/`);
}

export function synthesizeShotPlanFromManifest(
  manifest: ValidatedClipManifest,
  overrides?: {
    keepOverride?: boolean;
    renderRevision?: number;
    shots?: ValidatedShotPlanEntry[];
  }
): ValidatedShotPlan {
  if (manifest.shotPlan && !overrides?.shots) {
    return {
      ...manifest.shotPlan,
      clipId: manifest.clipId,
      renderRevision: overrides?.renderRevision ?? manifest.shotPlan.renderRevision,
      keepOverride: overrides?.keepOverride ?? manifest.shotPlan.keepOverride,
    };
  }

  const baseLayout: ShotPlanLayout =
    manifest.framing.mode === 'split'
      ? 'two_up'
      : manifest.framing.mode === 'blur-fit' || manifest.framing.mode === 'letterbox'
        ? 'blur_fit'
        : 'solo_track';

  const shots: ValidatedShotPlanEntry[] =
    overrides?.shots && overrides.shots.length > 0
      ? overrides.shots
      : [
          {
            id: 'shot-1',
            startSec: 0,
            endSec: Math.max(0.1, manifest.totalDurationSec),
            layout: baseLayout,
            focusX: manifest.framing.focusX,
            topFocusX: manifest.framing.topFocusX,
            bottomFocusX: manifest.framing.bottomFocusX,
            offsetY: manifest.framing.offsetY,
            topOffsetY: 0,
            bottomOffsetY: 0,
            zoom: 1,
            topZoom: 1,
            bottomZoom: 1,
            punchInZoom: false,
            splitDivider: true,
            splitGapPx: baseLayout === 'two_up' ? 4 : 0,
            cinemaVignette: false,
            isManualOverride: Boolean(overrides?.keepOverride),
          },
        ];

  return {
    version: 1,
    clipId: manifest.clipId,
    renderRevision: Math.max(
      1,
      Math.floor(overrides?.renderRevision ?? manifest.shotPlan?.renderRevision ?? 1)
    ),
    keepOverride: Boolean(overrides?.keepOverride ?? manifest.shotPlan?.keepOverride ?? false),
    easingMode: manifest.shotPlan?.easingMode ?? 'step',
    speakerHoldSec: manifest.shotPlan?.speakerHoldSec ?? 1.8,
    lowConfidenceFallback: manifest.shotPlan?.lowConfidenceFallback ?? 'hold',
    shots,
  };
}

/**
 * Ensures object keys never traverse directories or leave expected prefixes.
 */
export function validateSafeObjectKey(key: string, requiredPrefix: string): string {
  const cleaned = key.trim();
  if (
    !cleaned ||
    cleaned.includes('..') ||
    cleaned.includes('\0') ||
    cleaned.startsWith('/') ||
    !cleaned.startsWith(requiredPrefix)
  ) {
    throw new Error(`Invalid object key for prefix ${requiredPrefix}`);
  }
  return cleaned;
}

export function resolveOutputDimensions(manifest: ValidatedClipManifest): {
  width: number;
  height: number;
} {
  const { aspectRatio, resolution } = manifest.framing;
  const maxLong = resolution === '480p' ? 854 : resolution === '720p' ? 1280 : 1920;

  if (aspectRatio === '9:16') {
    const h = maxLong;
    const w = Math.floor((h * 9) / 16 / 2) * 2;
    return { width: w, height: h };
  }
  if (aspectRatio === '4:5') {
    const h = resolution === '480p' ? 600 : resolution === '720p' ? 900 : 1350;
    const w = Math.floor((h * 4) / 5 / 2) * 2;
    return { width: w, height: h };
  }
  if (aspectRatio === '1:1') {
    const s = resolution === '480p' ? 480 : resolution === '720p' ? 720 : 1080;
    return { width: s, height: s };
  }
  const h = resolution === '480p' ? 480 : resolution === '720p' ? 720 : 1080;
  const w = Math.floor((h * 16) / 9 / 2) * 2;
  return { width: w, height: h };
}
