import {
  CaptionCaseMode,
  CaptionDisplayMode,
  CaptionFontFamily,
  CaptionFontSizePreset,
  CaptionLine,
  CaptionPresetId,
  CaptionStyleSettings,
  CaptionWord,
  CaptionYPosition,
  DEFAULT_CAPTION_STYLE,
  RecentCaptionEntry,
} from '../types/studio';

const RECENT_CAPTIONS_STORAGE_KEY = 'clipcut_recent_captions_v1';
const MAX_RECENT_CAPTIONS = 25;

export const QUICK_EMOJIS = [
  '🔥', '😂', '🤯', '💯', '⚡', '🎬', '✨', '👀', '🙌', '❤️',
  '🚀', '🎯', '👏', '💡', '✅', '⚠️', '👇', '🎉', '💬', '🎵',
  '😱', '🏆', '💪', '⭐', '🤝', '📌', '🎥', '😎', '🤣', '😍',
] as const;

export const CAPTION_PRESET_OPTIONS: {
  id: CaptionPresetId;
  label: string;
  hint: string;
}[] = [
  { id: 'podcast-subtitle', label: 'Podcast Subtitle', hint: 'Clean crisp text, subtle shadow' },
  { id: 'clean-box', label: 'Clean Box', hint: 'Rounded dark backdrop pill' },
  { id: 'minimal-outline', label: 'Minimal Outline', hint: 'No box, slim legible stroke' },
  { id: 'highlight-word', label: 'Highlight Word', hint: 'Emphasized active word accent' },
  { id: 'lower-third', label: 'Lower-Third Bar', hint: 'Editorial bar with left accent' },
  { id: 'karaoke', label: 'Karaoke', hint: 'Progressive word-by-word highlight' },
];

export const CAPTION_FONT_SIZE_PRESETS: {
  id: CaptionFontSizePreset;
  label: string;
  scale: number;
}[] = [
  { id: 'sm', label: 'S', scale: 0.78 },
  { id: 'md', label: 'M', scale: 1.0 },
  { id: 'lg', label: 'L', scale: 1.18 },
  { id: 'xl', label: 'XL', scale: 1.35 },
];

export const CAPTION_FONT_FAMILY_OPTIONS: {
  id: CaptionFontFamily;
  label: string;
  stack: string;
}[] = [
  {
    id: 'inter',
    label: 'Sans (Inter)',
    stack:
      'Inter, system-ui, -apple-system, "Segoe UI", "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif',
  },
  {
    id: 'poppins',
    label: 'Rounded',
    stack:
      '"Trebuchet MS", "Avenir Next", "Nunito", system-ui, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif',
  },
  {
    id: 'georgia',
    label: 'Editorial Serif',
    stack:
      'Georgia, "Times New Roman", serif, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"',
  },
  {
    id: 'mono',
    label: 'Mono',
    stack:
      '"SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace, "Apple Color Emoji", "Segoe UI Emoji"',
  },
];

export function resolveCaptionFontStack(family?: CaptionFontFamily): string {
  const match = CAPTION_FONT_FAMILY_OPTIONS.find((opt) => opt.id === family);
  return (match ?? CAPTION_FONT_FAMILY_OPTIONS[0]).stack;
}

export function loadRecentCaptions(): RecentCaptionEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_CAPTIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is RecentCaptionEntry =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as RecentCaptionEntry).text === 'string' &&
          (item as RecentCaptionEntry).text.trim().length > 0
      )
      .slice(0, MAX_RECENT_CAPTIONS);
  } catch {
    return [];
  }
}

export function saveRecentCaption(text: string): RecentCaptionEntry[] {
  const cleaned = text.trim();
  if (!cleaned || typeof window === 'undefined') return loadRecentCaptions();

  const existing = loadRecentCaptions().filter(
    (entry) => entry.text.toLowerCase() !== cleaned.toLowerCase()
  );
  const next: RecentCaptionEntry[] = [
    { id: `cap-rec-${Date.now()}-${Math.floor(Math.random() * 1000)}`, text: cleaned, usedAt: Date.now() },
    ...existing,
  ].slice(0, MAX_RECENT_CAPTIONS);

  try {
    window.localStorage.setItem(RECENT_CAPTIONS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function removeRecentCaption(id: string): RecentCaptionEntry[] {
  if (typeof window === 'undefined') return [];
  const next = loadRecentCaptions().filter((entry) => entry.id !== id);
  try {
    window.localStorage.setItem(RECENT_CAPTIONS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  return next;
}

export function clearRecentCaptions(): RecentCaptionEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    window.localStorage.removeItem(RECENT_CAPTIONS_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
  return [];
}

export function applyCaptionCase(text: string, textCase: CaptionCaseMode): string {
  if (textCase === 'upper') return text.toUpperCase();
  if (textCase === 'title') {
    return text.replace(/\b([a-zA-Z])(\w*)/g, (_, first: string, rest: string) =>
      `${first.toUpperCase()}${rest.toLowerCase()}`
    );
  }
  return text;
}

export interface ExpandedCaptionSegment {
  startSec: number;
  endSec: number;
  text: string;
  position: CaptionYPosition;
  highlightWordIdx?: number; // index within chunk for highlight-word / karaoke
  revealCount?: number; // for karaoke progressive highlight
}

/**
 * Validates, clamps to [0, clipDuration], sorts, and resolves non-empty caption lines
 * so captions never cut off early or drift past the end of the exported clip.
 */
export function sanitizeAndClampCaptions(
  lines: CaptionLine[],
  clipDuration?: number
): CaptionLine[] {
  const hasMax = typeof clipDuration === 'number' && Number.isFinite(clipDuration) && clipDuration > 0;
  const maxDur = hasMax ? clipDuration : Infinity;

  const cleaned = lines
    .filter((l) => l.text.trim().length > 0)
    .map((l) => {
      const rawStart = Number.isFinite(l.startSec) ? l.startSec : 0;
      const rawEnd = Number.isFinite(l.endSec) ? l.endSec : rawStart + 2;
      const startSec = Math.max(0, Math.min(maxDur, rawStart));
      const endSec = Math.max(startSec, Math.min(maxDur, rawEnd));
      return {
        ...l,
        text: l.text.trim(),
        startSec,
        endSec,
      };
    })
    .filter((l) => l.endSec - l.startSec >= 0.08)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

  // Prevent overlapping lines from hiding one another during concat timeline generation
  const nonOverlapping: CaptionLine[] = [];
  for (const line of cleaned) {
    const prev = nonOverlapping[nonOverlapping.length - 1];
    if (prev && line.startSec < prev.endSec) {
      if (line.startSec > prev.startSec + 0.08) {
        prev.endSec = line.startSec;
      } else {
        // Same start: skip duplicate or advance slightly if possible
        const adjustedStart = Math.min(line.endSec, prev.endSec);
        if (line.endSec - adjustedStart < 0.08) continue;
        nonOverlapping.push({ ...line, startSec: adjustedStart });
        continue;
      }
    }
    nonOverlapping.push({ ...line });
  }

  return nonOverlapping;
}

/**
 * Generates a single transparent RGBA PNG matching target canvas dimensions,
 * reused for all silent gaps between captions in the FFmpeg concat stream.
 */
export async function renderBlankTransparentPng(
  canvasWidth: number,
  canvasHeight: number
): Promise<Uint8Array> {
  const w = Math.max(2, Math.floor(canvasWidth / 2) * 2);
  const h = Math.max(2, Math.floor(canvasHeight / 2) * 2);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, w, h);
  }
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Failed to create transparent blank caption frame.'));
    }, 'image/png');
  });
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Allocates word-level timestamps proportionally to spoken length plus punctuation pauses,
 * strictly clamped inside [line.startSec, line.endSec].
 */
export function buildWeightedWordTimings(
  line: Pick<CaptionLine, 'text' | 'startSec' | 'endSec'>
): CaptionWord[] {
  const words = line.text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const start = Number.isFinite(line.startSec) ? line.startSec : 0;
  const end = Number.isFinite(line.endSec) ? Math.max(start + 0.08, line.endSec) : start + 1;
  const dur = end - start;

  const weights = words.map((raw) => {
    const cleanLen = raw.replace(/[^a-zA-Z0-9]/g, '').length;
    const base = Math.max(1.2, cleanLen + 0.6);
    if (/[.!?]$/.test(raw)) return base + 2.2;
    if (/[,;:—–-]$/.test(raw)) return base + 1.1;
    return base;
  });
  const totalWeight = weights.reduce((s, w) => s + w, 0) || words.length;

  let cursor = start;
  return words.map((word, idx) => {
    const share = (weights[idx] / totalWeight) * dur;
    const wStart = Math.round(cursor * 100) / 100;
    cursor += share;
    const wEnd = idx === words.length - 1 ? Math.round(end * 100) / 100 : Math.round(Math.min(end, cursor) * 100) / 100;
    return {
      word,
      startSec: Math.max(start, Math.min(end, wStart)),
      endSec: Math.max(Math.min(end, wStart), Math.min(end, wEnd)),
    };
  });
}

/**
 * Returns validated existing word timings when they match the line text and remain
 * monotonic within [line.startSec, line.endSec]; otherwise synthesizes weighted timings.
 */
export function ensureCaptionWords(line: CaptionLine): CaptionWord[] {
  const tokens = line.text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  if (Array.isArray(line.words) && line.words.length === tokens.length) {
    const valid = line.words.every((w, i) => {
      if (!w || !Number.isFinite(w.startSec) || !Number.isFinite(w.endSec)) return false;
      if (w.endSec < w.startSec) return false;
      if (i > 0 && w.startSec < line.words![i - 1].startSec - 0.01) return false;
      return true;
    });
    if (valid) {
      return line.words.map((w, i) => ({
        word: tokens[i],
        startSec: Math.max(line.startSec, Math.min(line.endSec, w.startSec)),
        endSec: Math.max(
          Math.max(line.startSec, Math.min(line.endSec, w.startSec)),
          Math.min(line.endSec, w.endSec)
        ),
      }));
    }
  }

  return buildWeightedWordTimings(line);
}

function expandWithGranularity(
  lines: CaptionLine[],
  displayMode: CaptionDisplayMode,
  preset: CaptionPresetId,
  enableWordSteps: boolean
): ExpandedCaptionSegment[] {
  const out: ExpandedCaptionSegment[] = [];

  for (const line of lines) {
    const timedWords = ensureCaptionWords(line);
    if (timedWords.length === 0) continue;
    const words = timedWords.map((w) => w.word);

    if (displayMode === 'line' || words.length <= 2) {
      if (enableWordSteps && (preset === 'karaoke' || preset === 'highlight-word') && words.length > 1) {
        timedWords.forEach((tw, idx) => {
          out.push({
            startSec: tw.startSec,
            endSec: Math.max(tw.startSec + 0.04, tw.endSec),
            text: words.join(' '),
            position: line.position,
            highlightWordIdx: idx,
            revealCount: idx + 1,
          });
        });
      } else {
        out.push({
          startSec: line.startSec,
          endSec: line.endSec,
          text: words.join(' '),
          position: line.position,
          highlightWordIdx: preset === 'highlight-word' ? Math.floor(words.length / 2) : undefined,
          revealCount: preset === 'karaoke' ? words.length : undefined,
        });
      }
      continue;
    }

    const chunkSize = displayMode === 'word-pop' ? 2 : 4;
    const chunks: CaptionWord[][] = [];
    for (let i = 0; i < timedWords.length; i += chunkSize) {
      chunks.push(timedWords.slice(i, i + chunkSize));
    }

    chunks.forEach((chunkTimed) => {
      const cs = chunkTimed[0].startSec;
      const ce = Math.max(cs + 0.04, chunkTimed[chunkTimed.length - 1].endSec);
      const chunkText = chunkTimed.map((w) => w.word).join(' ');

      if (enableWordSteps && (preset === 'karaoke' || preset === 'highlight-word') && chunkTimed.length > 1) {
        chunkTimed.forEach((tw, wIdx) => {
          out.push({
            startSec: tw.startSec,
            endSec: Math.max(tw.startSec + 0.04, tw.endSec),
            text: chunkText,
            position: line.position,
            highlightWordIdx: wIdx,
            revealCount: wIdx + 1,
          });
        });
      } else {
        out.push({
          startSec: cs,
          endSec: ce,
          text: chunkText,
          position: line.position,
          highlightWordIdx:
            preset === 'highlight-word' ? Math.min(chunkTimed.length - 1, 1) : undefined,
          revealCount: preset === 'karaoke' ? chunkTimed.length : undefined,
        });
      }
    });
  }

  return out;
}

/**
 * Expands editable caption lines into timed display segments across the FULL clip duration.
 * Never truncates trailing lines: if word-by-word steps exceed maxSegments, it gracefully
 * steps down to chunk-level (then line-level) so 0s..clipDuration is always covered.
 */
export function expandCaptionDisplaySegments(
  lines: CaptionLine[],
  displayMode: CaptionDisplayMode,
  preset: CaptionPresetId,
  maxSegments = 180,
  clipDuration?: number
): ExpandedCaptionSegment[] {
  const sanitized = sanitizeAndClampCaptions(lines, clipDuration);
  if (sanitized.length === 0) return [];

  // Attempt 1: full requested mode including word-level karaoke/highlight steps
  const full = expandWithGranularity(sanitized, displayMode, preset, true);
  if (full.length <= maxSegments) return full;

  // Attempt 2: chunked without per-word frames (covers full clip in far fewer PNGs)
  const chunkedNoWords = expandWithGranularity(
    sanitized,
    displayMode === 'line' ? 'line' : 'chunked',
    preset,
    false
  );
  if (chunkedNoWords.length <= maxSegments) return chunkedNoWords;

  // Attempt 3: full line-by-line (never cuts off the end of the video!)
  return expandWithGranularity(sanitized, 'line', preset, false);
}

/**
 * Computes the vertical center fraction (0..1) for a caption position, accounting for
 * the actual video frame location inside a letterboxed or blur-fit portrait canvas.
 */
export function computeCaptionCenterRatio(
  position: CaptionYPosition,
  canvasWidth: number,
  canvasHeight: number,
  sourceWidth = 0,
  sourceHeight = 0,
  offsetY = 0
): number {
  if (position === 'top') return 0.14;
  if (position === 'center') return 0.5;
  if (position === 'bottom') return 0.86;

  // 'below-video': place cleanly inside the lower black bar just under the video frame
  if (sourceWidth > 0 && sourceHeight > 0 && canvasWidth > 0 && canvasHeight > 0) {
    const srcRatio = sourceWidth / sourceHeight;
    const targetRatio = canvasWidth / canvasHeight;
    if (srcRatio > targetRatio + 0.05) {
      const scaledH = canvasWidth / srcRatio;
      const slack = Math.max(0, canvasHeight - scaledH);
      const normOffset = Math.max(-1, Math.min(1, offsetY / 100));
      const frameTop = Math.max(0, Math.min(slack, (slack / 2) * (1 + normOffset)));
      const frameBottom = frameTop + scaledH;
      const lowerBarH = canvasHeight - frameBottom;
      if (lowerBarH >= canvasHeight * 0.11) {
        const y = frameBottom + Math.min(lowerBarH * 0.36, canvasHeight * 0.09);
        return Math.max(0.18, Math.min(0.86, y / canvasHeight));
      }
    }
  }
  return 0.78;
}

/**
 * Wraps caption text into at most 2 balanced lines so captions never turn into a tall block
 * covering the speaker's face.
 */
function wrapBalancedTwoLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (ctx.measureText(clean).width <= maxWidth) return [clean];

  const words = clean.split(' ');
  if (words.length <= 1) return [clean];

  let bestSplit = 1;
  let bestScore = Infinity;

  for (let i = 1; i < words.length; i++) {
    const l1 = words.slice(0, i).join(' ');
    const l2 = words.slice(i).join(' ');
    const w1 = ctx.measureText(l1).width;
    const w2 = ctx.measureText(l2).width;
    const overflowPenalty = Math.max(0, w1 - maxWidth) * 10 + Math.max(0, w2 - maxWidth) * 10;
    const balanceDiff = Math.abs(w1 - w2);
    const score = overflowPenalty + balanceDiff;
    if (score < bestScore) {
      bestScore = score;
      bestSplit = i;
    }
  }

  return [words.slice(0, bestSplit).join(' '), words.slice(bestSplit).join(' ')];
}

function drawWordsLine(
  ctx: CanvasRenderingContext2D,
  lineText: string,
  centerX: number,
  centerY: number,
  fontSize: number,
  preset: CaptionPresetId,
  globalWordOffset: number,
  highlightWordIdx?: number,
  revealCount?: number
) {
  const words = lineText.split(' ').filter(Boolean);
  if (words.length === 0) return;

  const isHighlightedPreset = preset === 'highlight-word' || preset === 'karaoke';
  if (!isHighlightedPreset) {
    if (preset === 'minimal-outline') {
      ctx.lineWidth = Math.max(3, Math.round(fontSize * 0.14));
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
      ctx.lineJoin = 'round';
      ctx.strokeText(lineText, centerX, centerY);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(lineText, centerX, centerY);
    } else if (preset === 'podcast-subtitle') {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
      ctx.shadowBlur = Math.max(4, Math.round(fontSize * 0.25));
      ctx.shadowOffsetY = Math.max(2, Math.round(fontSize * 0.06));
      ctx.lineWidth = Math.max(2, Math.round(fontSize * 0.09));
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
      ctx.lineJoin = 'round';
      ctx.strokeText(lineText, centerX, centerY);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(lineText, centerX, centerY);
      ctx.restore();
    } else {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(lineText, centerX, centerY);
    }
    return;
  }

  // Word-by-word rendering for highlight-word and karaoke
  const spaceW = ctx.measureText(' ').width;
  const widths = words.map((w) => ctx.measureText(w).width);
  const totalW = widths.reduce((sum, w) => sum + w, 0) + spaceW * Math.max(0, words.length - 1);

  let cursorX = centerX - totalW / 2;
  ctx.textAlign = 'left';

  words.forEach((word, i) => {
    const absIdx = globalWordOffset + i;
    const wWidth = widths[i];
    const isCurrent = highlightWordIdx !== undefined && absIdx === highlightWordIdx;
    const isRevealed =
      preset === 'karaoke' && revealCount !== undefined ? absIdx < revealCount : true;

    if (preset === 'highlight-word' && isCurrent) {
      const pillPadX = Math.round(fontSize * 0.18);
      const pillPadY = Math.round(fontSize * 0.1);
      ctx.fillStyle = '#2563EB';
      ctx.beginPath();
      ctx.roundRect(
        cursorX - pillPadX,
        centerY - fontSize * 0.56 - pillPadY * 0.5,
        wWidth + pillPadX * 2,
        fontSize * 1.12 + pillPadY,
        Math.round(fontSize * 0.22)
      );
      ctx.fill();
    }

    ctx.lineWidth = Math.max(2.5, Math.round(fontSize * 0.11));
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.lineJoin = 'round';
    ctx.strokeText(word, cursorX, centerY);

    if (preset === 'karaoke') {
      ctx.fillStyle = isCurrent ? '#FACC15' : isRevealed ? '#FFFFFF' : 'rgba(255,255,255,0.48)';
    } else if (preset === 'highlight-word') {
      ctx.fillStyle = isCurrent ? '#FFFFFF' : 'rgba(255,255,255,0.92)';
    } else {
      ctx.fillStyle = '#FFFFFF';
    }
    ctx.fillText(word, cursorX, centerY);

    cursorX += wWidth + spaceW;
  });

  ctx.textAlign = 'center';
}

export interface RenderCaptionMeta {
  sourceWidth?: number;
  sourceHeight?: number;
  offsetY?: number;
  highlightWordIdx?: number;
  revealCount?: number;
}

/**
 * Renders a single caption line/chunk (including native color emojis) onto a transparent PNG
 * sized exactly to the target video canvas with balanced 1–2 line wrapping (~86% width).
 */
export async function renderCaptionOverlayPng(
  line: Pick<CaptionLine, 'text' | 'position'>,
  canvasWidth: number,
  canvasHeight: number,
  style: CaptionStyleSettings = DEFAULT_CAPTION_STYLE,
  meta: RenderCaptionMeta = {}
): Promise<Uint8Array> {
  const w = Math.max(2, Math.floor(canvasWidth / 2) * 2);
  const h = Math.max(2, Math.floor(canvasHeight / 2) * 2);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable for caption rendering.');
  }

  ctx.clearRect(0, 0, w, h);

  const rawText = applyCaptionCase(line.text.trim(), style.textCase);
  if (rawText) {
    const minDim = Math.min(w, h);
    const scale = Math.max(0.65, Math.min(1.45, style.fontSizeScale || 1));
    const maxTextWidth = Math.round(w * 0.86);

    const fontFamily = resolveCaptionFontStack(style.fontFamily);
    const fontWeight = style.preset === 'podcast-subtitle' ? 700 : 800;

    // Start from a crisp subtitle size and step down if needed so text fits cleanly in 1-2 lines
    let fontSize = Math.round(Math.max(18, Math.min(54, minDim * 0.044 * scale)));
    let lines: string[] = [];

    for (let attempt = 0; attempt < 6; attempt++) {
      ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
      lines = wrapBalancedTwoLines(ctx, rawText, maxTextWidth);
      const widest = lines.reduce((m, l) => Math.max(m, ctx.measureText(l).width), 0);
      if (widest <= maxTextWidth || fontSize <= 18) break;
      fontSize = Math.max(18, Math.round(fontSize * 0.9));
    }

    if (lines.length > 0) {
      const lineHeight = Math.round(fontSize * 1.18);
      const padX = Math.round(fontSize * 0.48);
      const padY = Math.round(fontSize * 0.24);
      const maxLineW = lines.reduce((m, l) => Math.max(m, ctx.measureText(l).width), 0);
      const boxW = Math.min(Math.round(w * 0.92), Math.ceil(maxLineW + padX * 2));
      const boxH = Math.ceil(lines.length * lineHeight + padY * 2);

      const pos = line.position || style.yPosition;
      const centerRatio = computeCaptionCenterRatio(
        pos,
        w,
        h,
        meta.sourceWidth,
        meta.sourceHeight,
        meta.offsetY
      );
      const rawCenterY = Math.round(h * centerRatio);
      const centerY = Math.max(boxH / 2 + 20, Math.min(h - boxH / 2 - 20, rawCenterY));

      const boxX = Math.round((w - boxW) / 2);
      const boxY = Math.round(centerY - boxH / 2);

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      if (style.preset === 'clean-box') {
        const radius = Math.min(16, Math.round(fontSize * 0.34));
        ctx.fillStyle = 'rgba(10, 14, 23, 0.78)';
        ctx.beginPath();
        ctx.roundRect(boxX, boxY, boxW, boxH, radius);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.lineWidth = Math.max(1, Math.round(fontSize * 0.035));
        ctx.stroke();
      } else if (style.preset === 'lower-third') {
        const barW = Math.min(Math.round(w * 0.92), boxW + Math.round(fontSize * 0.5));
        const barX = Math.round((w - barW) / 2);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
        ctx.beginPath();
        ctx.roundRect(barX, boxY, barW, boxH, 6);
        ctx.fill();
        // Crisp editorial left accent strip
        ctx.fillStyle = '#3B82F6';
        ctx.fillRect(barX, boxY, Math.max(5, Math.round(fontSize * 0.18)), boxH);
      }

      const firstLineCenterY = boxY + padY + lineHeight / 2;
      let wordOffset = 0;
      lines.forEach((l, idx) => {
        const y = firstLineCenterY + idx * lineHeight;
        drawWordsLine(
          ctx,
          l,
          w / 2,
          y,
          fontSize,
          style.preset,
          wordOffset,
          meta.highlightWordIdx,
          meta.revealCount
        );
        wordOffset += l.split(' ').filter(Boolean).length;
      });
    }
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Failed to encode caption overlay PNG.'));
    }, 'image/png');
  });

  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Computes the slim horizontal band [bandY, bandY + bandH] covering caption placement
 * so PNG fallback exports decode only a fraction of full-frame RGBA pixels.
 */
export function computeCaptionOverlayBand(
  canvasWidth: number,
  canvasHeight: number,
  position: CaptionYPosition,
  sourceWidth = 0,
  sourceHeight = 0,
  offsetY = 0
): { width: number; height: number; y: number } {
  const w = Math.max(2, Math.floor(canvasWidth / 2) * 2);
  const h = Math.max(2, Math.floor(canvasHeight / 2) * 2);
  const bandH = Math.max(2, Math.min(h, Math.floor(Math.round(h * 0.28) / 2) * 2));
  const centerRatio = computeCaptionCenterRatio(position, w, h, sourceWidth, sourceHeight, offsetY);
  const rawY = Math.round(h * centerRatio - bandH / 2);
  const y = Math.max(0, Math.min(h - bandH, Math.floor(rawY / 2) * 2));
  return { width: w, height: bandH, y };
}

/**
 * Crops a rendered caption onto a slim band canvas [0, bandY, bandW, bandH] for fast fallback compositing.
 */
export async function renderCaptionBandPng(
  line: Pick<CaptionLine, 'text' | 'position'>,
  canvasWidth: number,
  canvasHeight: number,
  band: { width: number; height: number; y: number },
  style: CaptionStyleSettings = DEFAULT_CAPTION_STYLE,
  meta: RenderCaptionMeta = {}
): Promise<Uint8Array> {
  const w = Math.max(2, Math.floor(canvasWidth / 2) * 2);
  const h = Math.max(2, Math.floor(canvasHeight / 2) * 2);
  const fullBytes = await renderCaptionOverlayPng(line, w, h, style, meta);
  if (band.y === 0 && band.height >= h) {
    return fullBytes;
  }

  const blob = new Blob([fullBytes as unknown as BlobPart], { type: 'image/png' });
  const bitmap = await createImageBitmap(blob);
  try {
    const outCanvas = document.createElement('canvas');
    outCanvas.width = band.width;
    outCanvas.height = band.height;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) return fullBytes;
    ctx.drawImage(bitmap, 0, band.y, band.width, band.height, 0, 0, band.width, band.height);
    const outBlob = await new Promise<Blob>((resolve, reject) => {
      outCanvas.toBlob((b) => {
        if (b) resolve(b);
        else reject(new Error('Failed to encode cropped caption band PNG.'));
      }, 'image/png');
    });
    return new Uint8Array(await outBlob.arrayBuffer());
  } finally {
    bitmap.close();
  }
}

