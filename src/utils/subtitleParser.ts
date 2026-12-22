import { CaptionLine, CaptionYPosition } from '../types/studio';

function parseTimestampToSeconds(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if ([h, m, s].some((n) => Number.isNaN(n) || n < 0)) return null;
    return h * 3600 + m * 60 + s;
  }
  if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if ([m, s].some((n) => Number.isNaN(n) || n < 0)) return null;
    return m * 60 + s;
  }
  return null;
}

function stripCueTags(text: string): string {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

interface RawCue {
  startSec: number;
  endSec: number;
  text: string;
}

/**
 * Parses SRT or WebVTT subtitles into clip-relative CaptionLine entries.
 * Automatically detects whether cue timestamps are clip-relative (<= clipDur + 2s)
 * or absolute full-video timestamps (shifted by -clipStartSec and clamped to [0, clipDur]).
 */
export function parseSrtOrVtt(
  content: string,
  clipStartSec: number,
  clipEndSec: number,
  position: CaptionYPosition = 'bottom'
): CaptionLine[] {
  const clipDuration = Math.max(0.5, clipEndSec - clipStartSec);
  const normalized = content
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const blocks = normalized.split(/\n{2,}/);
  const rawCues: RawCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length === 0) continue;

    // Skip WebVTT header / NOTE / STYLE / REGION blocks.
    const head = lines[0].toUpperCase();
    if (
      head.startsWith('WEBVTT') ||
      head.startsWith('NOTE') ||
      head.startsWith('STYLE') ||
      head.startsWith('REGION')
    ) {
      continue;
    }

    const timingIdx = lines.findIndex((l) => l.includes('-->'));
    if (timingIdx === -1) continue;

    const timingLine = lines[timingIdx];
    const [startRaw, restRaw] = timingLine.split('-->');
    if (!startRaw || !restRaw) continue;
    const endRaw = restRaw.trim().split(/\s+/)[0];

    const startSec = parseTimestampToSeconds(startRaw);
    const endSec = parseTimestampToSeconds(endRaw);
    if (startSec === null || endSec === null || endSec <= startSec) continue;

    const text = stripCueTags(lines.slice(timingIdx + 1).join(' '));
    if (!text) continue;

    rawCues.push({ startSec, endSec, text });
  }

  if (rawCues.length === 0) return [];

  // Detect absolute vs clip-relative timestamps.
  const maxEnd = rawCues.reduce((max, c) => Math.max(max, c.endSec), 0);
  const useAbsoluteOffset = clipStartSec > 1 && maxEnd > clipDuration + 2;

  const now = Date.now();
  const mapped: CaptionLine[] = [];

  rawCues.forEach((cue, idx) => {
    const relStart = useAbsoluteOffset ? cue.startSec - clipStartSec : cue.startSec;
    const relEnd = useAbsoluteOffset ? cue.endSec - clipStartSec : cue.endSec;

    if (relEnd <= 0.05 || relStart >= clipDuration - 0.05) return;

    const clampedStart = Math.max(0, Math.min(clipDuration - 0.1, relStart));
    const clampedEnd = Math.max(clampedStart + 0.1, Math.min(clipDuration, relEnd));

    mapped.push({
      id: `srt-${now}-${idx}`,
      startSec: Number(clampedStart.toFixed(2)),
      endSec: Number(clampedEnd.toFixed(2)),
      text: cue.text,
      position,
    });
  });

  mapped.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  return mapped;
}
