import { isClipRenderCurrent, type GeneratedClip } from '../types/studio';
import { HORIZONTAL_SAFE_MARGIN_PCT, MIN_HEADROOM_PCT } from './exportPresets';
import type { IntroFrameAnalysis } from './introFrameGuard';

export type BatchQaSeverity = 'error' | 'warn';

export type BatchQaCode =
  | 'missing_captions'
  | 'clipped_head_risk'
  | 'tight_edge_margin'
  | 'black_or_glitch_intro'
  | 'stale_render'
  | 'low_confidence_shot'
  | 'long_clip_local_warn';

export interface BatchQaIssue {
  clipId: string;
  clipTitle: string;
  severity: BatchQaSeverity;
  code: BatchQaCode;
  message: string;
}

export interface BatchQaReport {
  checkedCount: number;
  readyCount: number;
  errorCount: number;
  warnCount: number;
  issues: BatchQaIssue[];
  issuesByClipId: Record<string, BatchQaIssue[]>;
}

/**
 * Runs a fast pre-export / pre-bulk-download Batch QA check flagging clipped heads,
 * tight edge margins, black/glitch intros, missing captions, stale renders, and low-confidence shots.
 */
export function runBatchQaCheck(
  clips: GeneratedClip[],
  options?: {
    introAnalysisByClipId?: Record<string, IntroFrameAnalysis | undefined>;
    workerAvailable?: boolean;
  }
): BatchQaReport {
  const issues: BatchQaIssue[] = [];
  const issuesByClipId: Record<string, BatchQaIssue[]> = {};
  let readyCount = 0;

  const pushIssue = (issue: BatchQaIssue) => {
    issues.push(issue);
    if (!issuesByClipId[issue.clipId]) issuesByClipId[issue.clipId] = [];
    issuesByClipId[issue.clipId].push(issue);
  };

  for (const clip of clips) {
    const dur = Math.max(0, clip.endSec - clip.startSec);
    const hasCaptions = clip.captions.some((c) => c.text.trim().length > 0);
    const s = clip.settings;
    const renderCurrent = isClipRenderCurrent(clip);
    if (renderCurrent) readyCount++;

    if (!clip.captionsAreAssembled && !hasCaptions) {
      pushIssue({
        clipId: clip.id,
        clipTitle: clip.title,
        severity: 'warn',
        code: 'missing_captions',
        message: 'No captions — transcribe before publishing for better retention.',
      });
    }

    if (s.aspectRatio !== 'original') {
      const headroom = s.headroomPct ?? MIN_HEADROOM_PCT;
      const effOffsetY = s.offsetY ?? 0;
      const segs = s.framingSegments ?? [];
      const hasClippedHeadRisk =
        effOffsetY > 28 ||
        (s.framingMode === 'crop' && (s.zoom ?? 1) > 1.24 && effOffsetY > 12) ||
        segs.some((seg) => (seg.offsetY ?? effOffsetY) > 32 || (seg.topOffsetY ?? 0) > 28) ||
        headroom < MIN_HEADROOM_PCT;

      if (hasClippedHeadRisk) {
        pushIssue({
          clipId: clip.id,
          clipTitle: clip.title,
          severity: 'error',
          code: 'clipped_head_risk',
          message: 'High Y-offset or zoom may clip speaker headroom — lower offsetY or zoom.',
        });
      }

      const hasTightEdge =
        s.framingMode === 'crop' &&
        (s.focusX < HORIZONTAL_SAFE_MARGIN_PCT ||
          s.focusX > 100 - HORIZONTAL_SAFE_MARGIN_PCT ||
          segs.some(
            (seg) =>
              seg.mode === 'crop' &&
              (seg.focusX < HORIZONTAL_SAFE_MARGIN_PCT ||
                seg.focusX > 100 - HORIZONTAL_SAFE_MARGIN_PCT)
          ));

      if (hasTightEdge) {
        pushIssue({
          clipId: clip.id,
          clipTitle: clip.title,
          severity: 'warn',
          code: 'tight_edge_margin',
          message: `Crop focus X is inside the ${HORIZONTAL_SAFE_MARGIN_PCT}% border safe margin.`,
        });
      }
    }

    const intro = options?.introAnalysisByClipId?.[clip.id];
    if (intro?.hasBadIntro) {
      pushIssue({
        clipId: clip.id,
        clipTitle: clip.title,
        severity: 'error',
        code: 'black_or_glitch_intro',
        message: `${intro.reason} — trim ${intro.trimmedSec.toFixed(2)}s off the start.`,
      });
    }

    const lowConfSegs = (s.framingSegments ?? []).filter(
      (seg) => seg.confidence !== undefined && seg.confidence < 0.35
    );
    if (lowConfSegs.length > 0 && s.aspectRatio !== 'original') {
      pushIssue({
        clipId: clip.id,
        clipTitle: clip.title,
        severity: 'warn',
        code: 'low_confidence_shot',
        message: `${lowConfSegs.length} shot(s) have low speaker confidence — verify crop or switch to Blur-Fit.`,
      });
    }

    if (clip.exportResult?.url && !renderCurrent) {
      pushIssue({
        clipId: clip.id,
        clipTitle: clip.title,
        severity: 'warn',
        code: 'stale_render',
        message: 'Edits saved — Re-export to update.',
      });
    }

    if (dur >= 60 && !options?.workerAvailable && clip.renderEngine !== 'worker') {
      pushIssue({
        clipId: clip.id,
        clipTitle: clip.title,
        severity: 'warn',
        code: 'long_clip_local_warn',
        message: `${Math.round(dur)}s clip — switch to Cloud or Local Helper for faster exports.`,
      });
    }
  }

  return {
    checkedCount: clips.length,
    readyCount,
    errorCount: issues.filter((i) => i.severity === 'error').length,
    warnCount: issues.filter((i) => i.severity === 'warn').length,
    issues,
    issuesByClipId,
  };
}
