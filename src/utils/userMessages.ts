/**
 * Plain-English copy, status summaries, and actionable error recovery helpers
 * so technical internals stay tucked inside Advanced / Logs.
 */

export const SLOW_BROWSER_RENDER_HINT =
  'Still rendering — takes a few minutes in browser. Switch to Cloud or Local Helper for faster exports, or keep waiting.';

export type ErrorRecoveryActionKind =
  | 'retry'
  | 'draft-720p'
  | 'trim-intro'
  | 'copy';

export interface FriendlyErrorDescriptor {
  title: string;
  reason: string;
  primaryAction: {
    kind: ErrorRecoveryActionKind;
    label: string;
  };
  secondaryAction?: {
    kind: ErrorRecoveryActionKind;
    label: string;
  };
  rawDetails: string;
}

/**
 * Formats ready / needs-export counts in plain English for bulk bars.
 * Example: "1 ready to download · 2 need export"
 */
export function formatExportCountSummary(
  readyCount: number,
  unrenderedCount: number,
  outdatedCount: number
): string {
  const needsExportCount = Math.max(0, unrenderedCount + outdatedCount);
  const readyLabel = `${readyCount} ready to download`;
  if (needsExportCount === 0) {
    return readyLabel;
  }
  const needVerb = needsExportCount === 1 ? 'needs' : 'need';
  if (readyCount === 0) {
    return `${needsExportCount} ${needVerb} export`;
  }
  return `${readyLabel} · ${needsExportCount} ${needVerb} export`;
}

/**
 * Maps raw FFmpeg / network / quota / media errors into a clear title,
 * 1-line reason, and primary recovery button.
 */
export function describeErrorForUser(
  rawError: string | null | undefined,
  options?: { isLocalMode?: boolean }
): FriendlyErrorDescriptor {
  const raw = (rawError ?? '').trim() || 'Something went wrong while processing this video.';
  const lower = raw.toLowerCase();

  if (
    lower.includes('429') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted')
  ) {
    return {
      title: 'Daily limit reached',
      reason: 'The analysis service is busy or out of quota right now. Try again in a minute.',
      primaryAction: { kind: 'retry', label: 'Retry' },
      secondaryAction: { kind: 'copy', label: 'Copy Error Details' },
      rawDetails: raw,
    };
  }

  if (
    lower.includes('memory') ||
    lower.includes('oom') ||
    lower.includes('out of memory') ||
    lower.includes('array buffer') ||
    lower.includes('allocation') ||
    lower.includes('wasm') ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    return {
      title: 'This export needed too much browser memory',
      reason: 'Switch to a lighter 720p Draft preset or try Cloud / Local Helper for large clips.',
      primaryAction: { kind: 'draft-720p', label: 'Switch to 720p Draft' },
      secondaryAction: { kind: 'retry', label: 'Retry Export' },
      rawDetails: raw,
    };
  }

  if (
    lower.includes('black frame') ||
    lower.includes('corrupt') ||
    lower.includes('invalid data') ||
    lower.includes('pts') ||
    lower.includes('decode') ||
    lower.includes('intro') ||
    lower.includes('moov')
  ) {
    return {
      title: 'Opening frames could not be read cleanly',
      reason: 'Trimming the first 2 seconds usually skips damaged intro frames.',
      primaryAction: { kind: 'trim-intro', label: 'Trim First 2s' },
      secondaryAction: { kind: 'copy', label: 'Copy Error Details' },
      rawDetails: raw,
    };
  }

  if (
    lower.includes('network') ||
    lower.includes('fetch') ||
    lower.includes('unreachable') ||
    lower.includes('offline') ||
    lower.includes('econnrefused') ||
    lower.includes('failed to upload') ||
    lower.includes('502') ||
    lower.includes('503')
  ) {
    return {
      title: 'Could not reach the export server',
      reason: 'Check your connection or backend settings, then retry your export.',
      primaryAction: { kind: 'retry', label: 'Retry Export' },
      secondaryAction: { kind: 'copy', label: 'Copy Error Details' },
      rawDetails: raw,
    };
  }

  if (lower.includes('cancel')) {
    return {
      title: 'Export canceled',
      reason: 'No problem — your edits are saved and you can export whenever you are ready.',
      primaryAction: { kind: 'retry', label: 'Retry Export' },
      rawDetails: raw,
    };
  }

  return {
    title: 'Export did not finish',
    reason: options?.isLocalMode
      ? 'Try switching to 720p Draft for a faster, lighter browser export or retry.'
      : 'Retry the export or copy error details to share for troubleshooting.',
    primaryAction: options?.isLocalMode
      ? { kind: 'draft-720p', label: 'Switch to 720p Draft' }
      : { kind: 'retry', label: 'Retry Export' },
    secondaryAction: { kind: 'copy', label: 'Copy Error Details' },
    rawDetails: raw,
  };
}

/**
 * Turns verbose technical status log messages into calm plain-English status copy
 * while leaving raw logs untouched inside the Advanced / Logs drawer.
 */
export function humanizeStatusMessage(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return 'Ready when you are.';
  const lower = s.toLowerCase();

  if (lower.includes('ffmpeg') && (lower.includes('loading') || lower.includes('fetching'))) {
    return 'Preparing video engine in your browser...';
  }
  if (lower.includes('store)') || lower.includes('zip ready')) {
    return s.replace(/,\s*STORE/gi, '').replace(/\s*\(STORE[^)]*\)/gi, '');
  }
  if (lower.includes('shotplan')) {
    return 'Preparing clip edits for export...';
  }
  if (lower.includes('libass') || lower.includes('ass subtitles')) {
    return 'Adding captions to video...';
  }
  if (lower.includes('re-queue') || lower.includes('outdated')) {
    return 'Edits saved — Re-export to update';
  }
  if (lower.includes('idle')) {
    return 'Ready when you are.';
  }
  return s;
}
