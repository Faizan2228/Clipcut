import type { CaptionLine, GeneratedClip } from '../types/studio';
import { clamp, roundSeconds } from './time';

export interface HookWindowSuggestion {
  score: number; // 0..100
  label: 'Strong' | 'Good' | 'Mild';
  startOffsetSec: number;
  endOffsetSec: number;
  reason: string;
}

const HOOK_POWER_WORDS = new Set([
  'why', 'how', 'secret', 'stop', 'mistake', 'never', 'always', 'truth',
  'biggest', 'actually', 'wait', 'crazy', 'insane', 'surprising', 'lesson',
  'problem', 'fix', 'first', 'most', 'worst', 'best', 'money', 'time',
]);

const FILLER_REGEX = /\b(um+|uh+|er+|ah+|like,?\s+you\s+know|you\s+know,?|i\s+mean,?|sort\s+of|kind\s+of|basically,?|literally,?)\b/gi;

/**
 * Scores the strongest opening 3–5s hook window using transcript curiosity signals,
 * numbers, questions, pacing density, and front-loaded speech energy.
 */
export function scoreClipHookWindow(clip: GeneratedClip): HookWindowSuggestion {
  const dur = Math.max(0.5, clip.endSec - clip.startSec);
  const lines = clip.captions.filter((c) => c.text.trim().length > 0);
  if (lines.length === 0) {
    return {
      score: 48,
      label: 'Mild',
      startOffsetSec: 0,
      endOffsetSec: roundSeconds(Math.min(dur, 4.0)),
      reason: 'Add captions to score spoken hook words.',
    };
  }

  let bestScore = 0;
  let bestLine = lines[0];
  let bestReason = 'Clear opening line';

  for (const line of lines) {
    const text = line.text.trim();
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const lineDur = Math.max(0.5, line.endSec - line.startSec);
    const wps = words.length / lineDur;
    let score = 42;
    const tags: string[] = [];

    if (text.includes('?')) {
      score += 18;
      tags.push('question');
    }
    if (text.includes('!')) {
      score += 8;
      tags.push('energy');
    }
    if (/\d/.test(text)) {
      score += 12;
      tags.push('specific stat');
    }
    const powerHits = words.filter((w) => HOOK_POWER_WORDS.has(w.replace(/[^a-z]/g, ''))).length;
    if (powerHits > 0) {
      score += Math.min(20, powerHits * 10);
      tags.push('curiosity hook');
    }
    if (wps >= 2.2 && wps <= 4.4) {
      score += 10;
      tags.push('snappy pacing');
    }
    if (line.startSec <= 3.5) {
      score += 8;
    }

    const clamped = Math.min(99, Math.round(score));
    if (clamped > bestScore) {
      bestScore = clamped;
      bestLine = line;
      bestReason = tags.length > 0 ? tags.slice(0, 2).join(' + ') : 'High verbal clarity';
    }
  }

  const label: HookWindowSuggestion['label'] =
    bestScore >= 76 ? 'Strong' : bestScore >= 58 ? 'Good' : 'Mild';

  return {
    score: bestScore,
    label,
    startOffsetSec: roundSeconds(Math.max(0, bestLine.startSec)),
    endOffsetSec: roundSeconds(Math.min(dur, Math.max(bestLine.startSec + 3.0, bestLine.endSec))),
    reason: bestReason,
  };
}

/**
 * Strips common verbal fillers (um/uh/you know/etc.) and tightens excessive dead gaps
 * (> 1.4s) across caption lines non-destructively.
 */
export function trimFillersAndDeadGaps(
  captions: CaptionLine[],
  maxGapSec = 0.85
): { nextCaptions: CaptionLine[]; removedFillers: number; tightenedGaps: number } {
  let removedFillers = 0;
  let tightenedGaps = 0;

  const cleaned = captions
    .map((line) => {
      const matches = line.text.match(FILLER_REGEX);
      if (matches) removedFillers += matches.length;
      const nextText = line.text
        .replace(FILLER_REGEX, '')
        .replace(/\s{2,}/g, ' ')
        .replace(/^[,.\s]+/, '')
        .trim();
      return {
        ...line,
        text: nextText,
      };
    })
    .filter((line) => line.text.length > 0)
    .sort((a, b) => a.startSec - b.startSec);

  const nextCaptions = cleaned.map((line, idx) => {
    if (idx === 0) return line;
    const prev = cleaned[idx - 1];
    const gap = line.startSec - prev.endSec;
    if (gap > Math.max(1.1, maxGapSec + 0.35)) {
      tightenedGaps++;
      const shift = gap - maxGapSec;
      const dur = Math.max(0.25, line.endSec - line.startSec);
      const nextStart = roundSeconds(Math.max(prev.endSec + 0.05, line.startSec - shift * 0.65));
      return {
        ...line,
        startSec: nextStart,
        endSec: roundSeconds(nextStart + dur),
      };
    }
    return line;
  });

  return { nextCaptions, removedFillers, tightenedGaps };
}

/**
 * Computes deterministic beat-synced Punch-In Zoom emphasis intervals on strong cadence
 * peaks (caption starts / hook beats) so zoom hits land cleanly with the voice rhythm.
 */
export function computeBeatSyncedPunchInIntervals(
  clip: GeneratedClip
): Array<{ startSec: number; endSec: number; zoom: number }> {
  const dur = Math.max(0.5, clip.endSec - clip.startSec);
  const intervals: Array<{ startSec: number; endSec: number; zoom: number }> = [];
  const step = dur >= 35 ? 6.5 : 4.2;

  const capStarts = clip.captions
    .filter((c) => c.text.trim().length > 0)
    .map((c) => c.startSec)
    .sort((a, b) => a - b);

  for (let t = 0.2; t < dur - 1.2; t += step) {
    const nearest = capStarts.find((cs) => Math.abs(cs - t) <= 0.9);
    const hit = roundSeconds(clamp(nearest ?? t, 0, dur - 1.0));
    if (intervals.some((it) => Math.abs(it.startSec - hit) < 2.2)) continue;
    intervals.push({
      startSec: hit,
      endSec: roundSeconds(Math.min(dur, hit + 1.8)),
      zoom: 1.08,
    });
  }
  return intervals;
}
