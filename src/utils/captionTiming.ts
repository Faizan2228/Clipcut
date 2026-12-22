import type { CaptionLine, CaptionWord } from '../types/studio';
import { ensureCaptionWords, sanitizeAndClampCaptions } from './captionCanvas';

export interface NormalizeCaptionsOptions {
  /** Clip start timestamp on the original source video (seconds). */
  clipStartSec?: number;
  /** Total seconds trimmed from the clip's opening intro. */
  trimIntroSec?: number;
  /** Seconds of offset/trim ALREADY subtracted from captions (prevents double-shifting). */
  captionsOffsetAppliedSec?: number;
  /** Target clip duration (seconds) used to clamp all caption and word timestamps. */
  clipDuration?: number;
  /** True when captions already lie on a merged/assembled 0-based timeline. */
  captionsAreAssembled?: boolean;
}

export interface NormalizedCaptionsResult {
  captions: CaptionLine[];
  /** Amount subtracted during this normalization pass (0 when already shifted). */
  appliedShiftSec: number;
}

function roundMs(sec: number): number {
  return Math.round(sec * 1000) / 1000;
}

/**
 * Single source of truth for normalizing clip captions across Draft preview overlays,
 * FFmpeg ASS exports, and PNG fallbacks.
 *
 * Guarantees:
 * - Never double-shifts captions on re-render or repeated Trim Intro calls.
 * - Subtracts any unapplied trimIntroSec (or source-absolute clipStartSec) exactly once.
 * - Clamps every line and word timestamp strictly inside [0, clipDuration].
 * - Enforces monotonic, non-overlapping word timings so highlights never jump backward.
 */
export function normalizeCaptionsForClip(
  rawCaptions: CaptionLine[],
  options: NormalizeCaptionsOptions = {}
): NormalizedCaptionsResult {
  if (!Array.isArray(rawCaptions) || rawCaptions.length === 0) {
    return { captions: [], appliedShiftSec: 0 };
  }

  const nonEmpty = rawCaptions.filter((c) => c && typeof c.text === 'string' && c.text.trim().length > 0);
  if (nonEmpty.length === 0) {
    return { captions: [], appliedShiftSec: 0 };
  }

  const clipStartSec =
    typeof options.clipStartSec === 'number' && Number.isFinite(options.clipStartSec)
      ? Math.max(0, options.clipStartSec)
      : 0;
  const trimIntroSec =
    typeof options.trimIntroSec === 'number' && Number.isFinite(options.trimIntroSec)
      ? Math.max(0, options.trimIntroSec)
      : 0;
  const alreadyAppliedSec =
    typeof options.captionsOffsetAppliedSec === 'number' &&
    Number.isFinite(options.captionsOffsetAppliedSec)
      ? Math.max(0, options.captionsOffsetAppliedSec)
      : 0;
  const hasDuration =
    typeof options.clipDuration === 'number' &&
    Number.isFinite(options.clipDuration) &&
    options.clipDuration > 0;
  const maxDur = hasDuration ? Math.max(0.1, options.clipDuration!) : Infinity;

  let shiftSec = 0;

  if (!options.captionsAreAssembled) {
    // 1. Apply any pending trimIntroSec not already baked into the caption array.
    const pendingTrim = Math.max(0, trimIntroSec - alreadyAppliedSec);
    if (pendingTrim > 0.005) {
      shiftSec = pendingTrim;
    } else if (alreadyAppliedSec === 0 && clipStartSec > 0.5 && hasDuration) {
      // 2. Detect unshifted source-absolute captions (e.g. start >= clipStartSec and end > clipDuration).
      let minStart = Infinity;
      let maxEnd = -Infinity;
      for (const cap of nonEmpty) {
        if (Number.isFinite(cap.startSec)) minStart = Math.min(minStart, cap.startSec);
        if (Number.isFinite(cap.endSec)) maxEnd = Math.max(maxEnd, cap.endSec);
      }
      const clearlySourceAbsolute =
        minStart >= clipStartSec - 0.15 && maxEnd > maxDur + 0.5;
      if (clearlySourceAbsolute) {
        shiftSec = clipStartSec;
      }
    }
  }

  const shifted: CaptionLine[] = [];
  for (const line of nonEmpty) {
    const rawStart = Number.isFinite(line.startSec) ? line.startSec - shiftSec : 0;
    const rawEnd = Number.isFinite(line.endSec) ? line.endSec - shiftSec : rawStart + 1;
    if (rawEnd <= 0.04) continue;
    if (hasDuration && rawStart >= maxDur) continue;

    const lineStart = roundMs(Math.max(0, Math.min(maxDur, rawStart)));
    const lineEnd = roundMs(Math.max(lineStart + 0.08, Math.min(maxDur, rawEnd)));
    if (lineEnd - lineStart < 0.08) continue;

    let shiftedWords: CaptionWord[] | undefined;
    if (Array.isArray(line.words) && line.words.length > 0) {
      let prevEnd = lineStart;
      const mapped = line.words
        .map((w) => {
          const wsRaw = Number.isFinite(w.startSec) ? w.startSec - shiftSec : prevEnd;
          const weRaw = Number.isFinite(w.endSec) ? w.endSec - shiftSec : wsRaw + 0.08;
          const ws = roundMs(Math.max(prevEnd, Math.min(lineEnd, wsRaw)));
          const we = roundMs(Math.max(ws, Math.min(lineEnd, weRaw)));
          prevEnd = we;
          return { word: w.word, startSec: ws, endSec: we };
        })
        .filter((w) => w.word.trim().length > 0);
      if (mapped.length > 0) {
        shiftedWords = mapped;
      }
    }

    shifted.push({
      ...line,
      text: line.text.trim(),
      startSec: lineStart,
      endSec: lineEnd,
      ...(shiftedWords ? { words: shiftedWords } : {}),
    });
  }

  // Sort, de-overlap, and clamp strictly inside [0, maxDur]
  const sanitized = sanitizeAndClampCaptions(shifted, hasDuration ? maxDur : undefined);

  // Attach guaranteed monotonic word timings inside each sanitized line's exact bounds
  const normalized = sanitized.map((line) => {
    const words = ensureCaptionWords(line);
    let cursor = line.startSec;
    const clampedWords: CaptionWord[] = words.map((w, idx) => {
      const ws = roundMs(Math.max(cursor, Math.min(line.endSec, w.startSec)));
      const rawWe = idx === words.length - 1 ? Math.max(ws, line.endSec) : w.endSec;
      const we = roundMs(Math.max(ws + 0.01, Math.min(line.endSec, rawWe)));
      const safeEnd = Math.min(line.endSec, we);
      cursor = safeEnd;
      return {
        word: w.word,
        startSec: Math.min(ws, safeEnd),
        endSec: safeEnd,
      };
    });
    return {
      ...line,
      ...(clampedWords.length > 0 ? { words: clampedWords } : {}),
    };
  });

  return {
    captions: normalized,
    appliedShiftSec: shiftSec,
  };
}
