import type { LutPresetId } from '../types/manifest';
import type {
  CaptionFontFamily,
  CaptionPresetId,
  CaptionStyleSettings,
  DEFAULT_CAPTION_STYLE,
  GeneratedClip,
} from '../types/studio';
import type { AspectRatioOption, ExportQuality, ExportResolution, SafeZonePlatform } from './exportPresets';

export interface BrandKit {
  id: string;
  name: string;
  isBuiltIn?: boolean;
  fontFamily: CaptionFontFamily;
  captionPreset: CaptionPresetId;
  pillBackdrop: boolean;
  speakerColorCoding: boolean;
  wordEmphasis: boolean;
  lutPreset: LutPresetId;
  loudnessNormalize: boolean;
  safeZonePreset: SafeZonePlatform;
  aspectRatio: AspectRatioOption;
  resolution: ExportResolution;
  quality: ExportQuality;
}

export const LUT_PRESET_OPTIONS: { id: LutPresetId; label: string; cssFilter: string }[] = [
  { id: 'none', label: 'Natural (No LUT)', cssFilter: 'none' },
  { id: 'warm-cinema', label: 'Warm Cinema', cssFilter: 'contrast(1.06) saturate(1.12) sepia(0.08)' },
  { id: 'cool-studio', label: 'Cool Studio', cssFilter: 'contrast(1.05) saturate(0.95) hue-rotate(-6deg)' },
  { id: 'crisp-podcast', label: 'Crisp Podcast', cssFilter: 'contrast(1.09) saturate(1.06) brightness(1.02)' },
  { id: 'high-contrast', label: 'High Contrast', cssFilter: 'contrast(1.18) saturate(1.1)' },
];

export function resolveLutCssFilter(lutPreset?: LutPresetId): string {
  return LUT_PRESET_OPTIONS.find((opt) => opt.id === lutPreset)?.cssFilter ?? 'none';
}

export const BUILT_IN_BRAND_KITS: BrandKit[] = [
  {
    id: 'kit-podcast-pro',
    name: 'Podcast Pro',
    isBuiltIn: true,
    fontFamily: 'inter',
    captionPreset: 'clean-box',
    pillBackdrop: true,
    speakerColorCoding: true,
    wordEmphasis: true,
    lutPreset: 'crisp-podcast',
    loudnessNormalize: true,
    safeZonePreset: 'reels',
    aspectRatio: '9:16',
    resolution: '1080p',
    quality: 'medium',
  },
  {
    id: 'kit-editorial-serif',
    name: 'Editorial Warm',
    isBuiltIn: true,
    fontFamily: 'georgia',
    captionPreset: 'lower-third',
    pillBackdrop: true,
    speakerColorCoding: false,
    wordEmphasis: true,
    lutPreset: 'warm-cinema',
    loudnessNormalize: true,
    safeZonePreset: 'shorts',
    aspectRatio: '9:16',
    resolution: '1080p',
    quality: 'high',
  },
  {
    id: 'kit-creator-pop',
    name: 'Creator Pop',
    isBuiltIn: true,
    fontFamily: 'poppins',
    captionPreset: 'karaoke',
    pillBackdrop: false,
    speakerColorCoding: true,
    wordEmphasis: true,
    lutPreset: 'high-contrast',
    loudnessNormalize: true,
    safeZonePreset: 'tiktok',
    aspectRatio: '9:16',
    resolution: '1080p',
    quality: 'medium',
  },
];

const BRAND_KITS_STORAGE_KEY = 'clipcut_brand_kits_v1';

export function loadBrandKits(): BrandKit[] {
  if (typeof window === 'undefined') return BUILT_IN_BRAND_KITS;
  try {
    const raw = window.localStorage.getItem(BRAND_KITS_STORAGE_KEY);
    if (!raw) return BUILT_IN_BRAND_KITS;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return BUILT_IN_BRAND_KITS;
    const custom = parsed.filter(
      (k): k is BrandKit =>
        Boolean(k) &&
        typeof k === 'object' &&
        typeof (k as BrandKit).id === 'string' &&
        typeof (k as BrandKit).name === 'string' &&
        !(k as BrandKit).isBuiltIn
    );
    return [...BUILT_IN_BRAND_KITS, ...custom];
  } catch {
    return BUILT_IN_BRAND_KITS;
  }
}

export function saveCustomBrandKit(kit: Omit<BrandKit, 'id' | 'isBuiltIn'>): BrandKit[] {
  const existingCustom = loadBrandKits().filter((k) => !k.isBuiltIn);
  const nextKit: BrandKit = {
    ...kit,
    id: `kit-custom-${Date.now()}`,
    isBuiltIn: false,
  };
  const nextCustom = [...existingCustom, nextKit].slice(-12);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(BRAND_KITS_STORAGE_KEY, JSON.stringify(nextCustom));
    } catch {
      // Ignore storage quota failures
    }
  }
  return [...BUILT_IN_BRAND_KITS, ...nextCustom];
}

export function deleteCustomBrandKit(id: string): BrandKit[] {
  const nextCustom = loadBrandKits().filter((k) => !k.isBuiltIn && k.id !== id);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(BRAND_KITS_STORAGE_KEY, JSON.stringify(nextCustom));
    } catch {
      // Ignore storage quota failures
    }
  }
  return [...BUILT_IN_BRAND_KITS, ...nextCustom];
}

export function extractBrandKitFromClip(
  clip: GeneratedClip,
  name: string,
  defaultStyle: typeof DEFAULT_CAPTION_STYLE
): Omit<BrandKit, 'id' | 'isBuiltIn'> {
  const style: CaptionStyleSettings = {
    ...defaultStyle,
    ...(clip.captionStyle ?? {}),
  };
  return {
    name: name.trim() || `${clip.title.slice(0, 22)} Kit`,
    fontFamily: style.fontFamily ?? 'inter',
    captionPreset: style.preset,
    pillBackdrop: Boolean(style.pillBackdrop),
    speakerColorCoding: Boolean(style.speakerColorCoding),
    wordEmphasis: Boolean(style.wordEmphasis),
    lutPreset: clip.settings.lutPreset ?? 'none',
    loudnessNormalize: clip.settings.loudnessNormalize ?? true,
    safeZonePreset: clip.settings.safeZonePreset ?? 'off',
    aspectRatio: clip.settings.aspectRatio,
    resolution: clip.settings.resolution,
    quality: clip.settings.quality,
  };
}

export function applyBrandKitToClip(
  clip: GeneratedClip,
  kit: BrandKit,
  defaultStyle: typeof DEFAULT_CAPTION_STYLE
): GeneratedClip {
  const prevStyle: CaptionStyleSettings = {
    ...defaultStyle,
    ...(clip.captionStyle ?? {}),
  };
  return {
    ...clip,
    brandKitId: kit.id,
    settings: {
      ...clip.settings,
      aspectRatio: kit.aspectRatio,
      resolution: kit.resolution,
      quality: kit.quality,
      safeZonePreset: kit.safeZonePreset,
      lutPreset: kit.lutPreset,
      loudnessNormalize: kit.loudnessNormalize,
    },
    captionStyle: {
      ...prevStyle,
      preset: kit.captionPreset,
      fontFamily: kit.fontFamily,
      pillBackdrop: kit.pillBackdrop,
      speakerColorCoding: kit.speakerColorCoding,
      wordEmphasis: kit.wordEmphasis,
    },
  };
}
