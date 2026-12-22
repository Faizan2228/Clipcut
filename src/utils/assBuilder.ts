import {
  CaptionLine,
  CaptionStyleSettings,
  DEFAULT_CAPTION_STYLE,
} from '../types/studio';
import {
  applyCaptionCase,
} from './captionCanvas';
import { normalizeCaptionsForClip } from './captionTiming';
import type { SafeZonePlatform } from './exportPresets';

export interface BundledAssFont {
  filename: string;
  url: string;
}

/**
 * Lightweight local TTF fonts bundled in src/assets/fonts/ (~518 KB total)
 * so libass inside ffmpeg.wasm renders crisp text offline with zero CDN dependency.
 */
export const BUNDLED_ASS_FONTS: readonly BundledAssFont[] = [
  { filename: 'LiberationSans-Regular.ttf', url: '/src/assets/fonts/LiberationSans-Regular.ttf' },
  { filename: 'LiberationSans-Bold.ttf', url: '/src/assets/fonts/LiberationSans-Bold.ttf' },
  { filename: 'LiberationSerif-Bold.ttf', url: '/src/assets/fonts/LiberationSerif-Bold.ttf' },
  { filename: 'LiberationMono-Bold.ttf', url: '/src/assets/fonts/LiberationMono-Bold.ttf' },
] as const;

let cachedFontPayloadsPromise: Promise<Array<{ filename: string; bytes: Uint8Array }>> | null = null;

/**
 * Fetches bundled fonts once per browser session and reuses the in-memory buffers
 * across exports and batch workers.
 */
export async function loadBundledAssFonts(): Promise<Array<{ filename: string; bytes: Uint8Array }>> {
  if (!cachedFontPayloadsPromise) {
    cachedFontPayloadsPromise = Promise.all(
      BUNDLED_ASS_FONTS.map(async (font) => {
        const res = await fetch(font.url);
        if (!res.ok) {
          throw new Error(`Failed to load bundled subtitle font "${font.filename}" (${res.status}).`);
        }
        const buf = await res.arrayBuffer();
        return { filename: font.filename, bytes: new Uint8Array(buf) };
      })
    ).catch((err) => {
      cachedFontPayloadsPromise = null;
      throw err;
    });
  }
  return cachedFontPayloadsPromise;
}

/**
 * Detects pictographic / color emoji codepoints that Liberation TTF fonts do not include.
 * When present, callers can fall back cleanly to the compact canvas PNG caption band.
 */
export function captionsContainEmoji(captions: CaptionLine[]): boolean {
  const emojiRegex = /\p{Extended_Pictographic}/u;
  return captions.some((c) => c.text.trim().length > 0 && emojiRegex.test(c.text));
}

export function formatAssTime(sec: number): string {
  const clamped = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const totalCs = Math.round(clamped * 100);
  const h = Math.floor(totalCs / 360000);
  const m = Math.floor((totalCs % 360000) / 6000);
  const s = Math.floor((totalCs % 6000) / 100);
  const cs = totalCs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export function escapeAssText(text: string): string {
  return text.replace(/[{}\\]/g, '').replace(/\r?\n/g, '\\N');
}

/**
 * Escapes a virtual filesystem path for FFmpeg filtergraph arguments (e.g. ass='...').
 */
export function escapeFfmpegFilterPath(filePath: string): string {
  return filePath
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'");
}

const SPEAKER_ASS_ACCENTS_BGR = [
  '&H0066E0FF', // Warm amber-gold (Host)
  '&H00F8BD38', // Sky blue (Speaker 2)
  '&H0099F6E4', // Mint teal (Speaker 3)
  '&H00D4A8F9', // Soft rose (Speaker 4)
];

const SPEAKER_ASS_PRIMARY_BGR = [
  '&H0038BDF8', // Sky blue (BGR)
  '&H0080DE4A', // Emerald green (BGR)
  '&H0000D7FF', // Amber gold (BGR)
  '&H00FC84C0', // Violet (BGR)
];

function computeSafeZoneMarginV(
  yPosition: string | undefined,
  safeZone: SafeZonePlatform | undefined,
  height: number
): number {
  const sz = safeZone ?? 'off';
  if (yPosition === 'top') {
    return Math.round(height * (sz === 'off' ? 0.08 : 0.14));
  }
  if (yPosition === 'center') return 0;
  if (yPosition === 'below-video') {
    const base = sz === 'tiktok' ? 0.24 : sz === 'reels' ? 0.22 : sz === 'shorts' ? 0.21 : 0.14;
    return Math.round(height * base);
  }
  const bottomBase = sz === 'tiktok' ? 0.2 : sz === 'reels' ? 0.18 : sz === 'shorts' ? 0.17 : 0.09;
  return Math.round(height * bottomBase);
}

function resolveAssFontName(family?: CaptionStyleSettings['fontFamily']): string {
  if (family === 'georgia') return 'Liberation Serif';
  if (family === 'mono') return 'Liberation Mono';
  return 'Liberation Sans';
}

function resolveScaleFactor(style: CaptionStyleSettings): number {
  const raw = style.fontSizeScale;
  if (Number.isFinite(raw) && raw > 0) {
    return Math.max(0.65, Math.min(1.45, raw));
  }
  return 1;
}

export interface BuildAssOptions {
  clipStartSec?: number;
  trimIntroSec?: number;
  captionsOffsetAppliedSec?: number;
  captionsAreAssembled?: boolean;
  clipDuration?: number;
  safeZone?: SafeZonePlatform;
  /** Keep line chunks short on portrait canvases so captions stay 1-2 lines high. */
  maxWordsPerEvent?: number;
}

/**
 * Generates a complete ASS v4.00+ subtitle script honoring preset styles, pill backdrop,
 * speaker color-coding, word emphasis, zero-drift integer centisecond {\kf}/{\k} tags,
 * and Reels/Shorts/TikTok safe-zone margins. Mirrors server/src/worker.ts buildAssFromManifest.
 */
export function buildAssFromCaptions(
  captions: CaptionLine[],
  width: number,
  height: number,
  captionStyle: CaptionStyleSettings = DEFAULT_CAPTION_STYLE,
  options: BuildAssOptions = {}
): string {
  const w = Math.max(2, Math.floor(width / 2) * 2);
  const h = Math.max(2, Math.floor(height / 2) * 2);
  const { captions: sanitized } = normalizeCaptionsForClip(captions, {
    clipStartSec: options.clipStartSec,
    trimIntroSec: options.trimIntroSec,
    captionsOffsetAppliedSec: options.captionsOffsetAppliedSec,
    clipDuration: options.clipDuration,
    captionsAreAssembled: options.captionsAreAssembled,
  });

  const style = captionStyle ?? DEFAULT_CAPTION_STYLE;
  const scale = resolveScaleFactor(style);
  const fontSize = Math.round(Math.max(22, Math.min(72, Math.min(w, h) * 0.048 * scale)));
  const isKaraoke = style.preset === 'karaoke' || style.preset === 'highlight-word';
  const usePill = Boolean(
    style.pillBackdrop || style.preset === 'clean-box' || style.preset === 'lower-third'
  );
  const useSpeakerColor = Boolean(style.speakerColorCoding);
  const useWordEmphasis = Boolean(style.wordEmphasis);
  const borderStyle = usePill ? 3 : 1;
  const outline = usePill ? Math.max(6, Math.round(fontSize * 0.22)) : Math.max(2, Math.round(fontSize * 0.09));
  const shadow = usePill ? 0 : Math.max(1, Math.round(fontSize * 0.04));
  const fontName = resolveAssFontName(style.fontFamily);
  const safeZone = options.safeZone ?? 'off';
  const marginLR = safeZone === 'off' ? Math.round(w * 0.06) : Math.round(w * 0.09);

  // Use crisp white primary text for clean presets, bright amber highlight sweep for karaoke/highlight-word
  const defaultPrimary = isKaraoke ? '&H0000D7FF' : '&H00FFFFFF';
  const defaultSecondary = '&H00FFFFFF';
  const outlineColor = '&H00000000';
  const backColor = usePill ? '&H500F172A' : '&H80000000';

  const makeStyleLine = (name: string, primary: string, alignment: number, marginV: number) =>
    `Style: ${name},${fontName},${fontSize},${primary},${defaultSecondary},${outlineColor},${backColor},-1,0,0,0,100,100,0,0,${borderStyle},${outline},${shadow},${alignment},${marginLR},${marginLR},${marginV},1`;

  const positions = ['bottom', 'top', 'center', 'below-video'] as const;
  const styleLines: string[] = [];

  for (const pos of positions) {
    const alignment = pos === 'top' ? 8 : pos === 'center' ? 5 : 2;
    const marginV = computeSafeZoneMarginV(pos, safeZone, h);
    const suffix = pos === 'bottom' ? '' : `_${pos}`;
    styleLines.push(makeStyleLine(`Default${suffix}`, defaultPrimary, alignment, marginV));
    SPEAKER_ASS_PRIMARY_BGR.forEach((primary, idx) => {
      styleLines.push(makeStyleLine(`Spk${idx}${suffix}`, primary, alignment, marginV));
    });
  }

  const header = [
    '[Script Info]',
    'Title: ClipCut Subtitles',
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    `PlayResX: ${w}`,
    `PlayResY: ${h}`,
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styleLines,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const isPortrait = h > w;
  const defaultMaxWords =
    style.displayMode === 'word-pop' ? 3 : style.displayMode === 'chunked' ? (isPortrait ? 5 : 7) : 0;
  const maxWords = options.maxWordsPerEvent ?? defaultMaxWords;

  const events: string[] = [];
  for (const cap of sanitized) {
    const pos = cap.position || style.yPosition || 'bottom';
    const suffix = pos === 'bottom' ? '' : `_${pos}`;
    const spkIndex =
      useSpeakerColor && typeof cap.speakerId === 'number'
        ? Math.abs(cap.speakerId) % SPEAKER_ASS_PRIMARY_BGR.length
        : null;
    const styleName = `${spkIndex !== null ? `Spk${spkIndex}` : 'Default'}${suffix}`;
    const accentBgr =
      spkIndex !== null ? SPEAKER_ASS_ACCENTS_BGR[spkIndex] : '&H0000D7FF';

    const timedWords = cap.words ?? [];
    if (timedWords.length === 0) continue;
    const groups =
      maxWords > 0 && timedWords.length > maxWords
        ? chunkWords(timedWords, maxWords)
        : [timedWords];

    for (const grp of groups) {
      if (grp.length === 0) continue;
      const gStartCs = Math.round(grp[0].startSec * 100);
      const rawEndCs = Math.round(grp[grp.length - 1].endSec * 100);
      const gEndCs = Math.max(gStartCs + 8, rawEndCs);
      const startStr = formatAssTime(gStartCs / 100);
      const endStr = formatAssTime(gEndCs / 100);

      let body: string;
      if ((isKaraoke || useWordEmphasis) && grp.length > 0) {
        let cursorCs = gStartCs;
        const parts: string[] = [];
        for (const tw of grp) {
          const wStartCs = Math.max(cursorCs, Math.round(tw.startSec * 100));
          const wEndCs = Math.max(wStartCs + 1, Math.min(gEndCs, Math.round(tw.endSec * 100)));
          const gapCs = wStartCs - cursorCs;
          const durCs = Math.max(1, wEndCs - wStartCs);
          const transformed = applyCaptionCase(tw.word, style.textCase);
          const wt = escapeAssText(transformed);
          const strongWord =
            useWordEmphasis &&
            (tw.word.length >= 7 || /\d/.test(tw.word) || /[!?]$/.test(tw.word));
          if (isKaraoke) {
            const leadGap = gapCs > 0 ? `{\\k${gapCs}}` : '';
            parts.push(
              strongWord
                ? `${leadGap}{\\kf${durCs}\\b1\\fscx108\\fscy108\\c${accentBgr}}${wt}{\\r${styleName}}`
                : `${leadGap}{\\kf${durCs}}${wt}`
            );
          } else {
            parts.push(
              strongWord
                ? `{\\b1\\fscx106\\fscy106\\c${accentBgr}}${wt}{\\r${styleName}}`
                : wt
            );
          }
          cursorCs = wEndCs;
        }
        body = parts.join(' ');
      } else {
        const plain = grp.map((tw) => tw.word).join(' ');
        body = escapeAssText(applyCaptionCase(plain, style.textCase));
      }

      if (body.trim().length > 0) {
        events.push(`Dialogue: 0,${startStr},${endStr},${styleName},,0,0,0,,${body}`);
      }
    }
  }

  return [...header, ...events, ''].join('\n');
}

function chunkWords<T>(words: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < words.length; i += size) {
    out.push(words.slice(i, i + size));
  }
  return out;
}
