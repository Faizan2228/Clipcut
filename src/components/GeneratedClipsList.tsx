import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Bookmark,
  CheckCircle2,
  Download,
  Film,
  Image as ImageIcon,
  ListPlus,
  Loader2,
  Merge,
  MessageSquareText,
  Mic,
  Paintbrush,
  Pencil,
  PlaySquare,
  Shield,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  appendRevisionCacheBuster,
  DEFAULT_CAPTION_STYLE,
  getClipOriginBadge,
  isClipRenderCurrent,
  type GeneratedClip,
} from '../types/studio';
import { runBatchQaCheck } from '../utils/batchQa';
import {
  extractBrandKitFromClip,
  loadBrandKits,
  saveCustomBrandKit,
  type BrandKit,
} from '../utils/brandKits';
import { evaluateFramingAtTime } from '../utils/exportPresets';
import { computeClipAssembledDuration } from '../utils/sequenceBuilder';
import {
  buildStoreZipBlob,
  MAX_ZIP_BYTES,
  runStaggeredDownloads,
  StoreZipEntry,
  triggerBlobDownload,
  ZipLimitExceededError,
} from '../utils/storeZip';
import {
  extractClipStyleTemplate,
  summarizeStyleTemplate,
} from '../utils/styleBroadcast';
import { formatBytes, formatTimecode } from '../utils/time';
import { formatExportCountSummary } from '../utils/userMessages';

type DownloadMode = 'zip' | 'staggered';

export interface ClipQueueState {
  status: 'pending' | 'rendering' | 'done' | 'error';
  progress: number;
  error?: string;
}

interface GeneratedClipsListProps {
  clips: GeneratedClip[];
  activeClipId: string | null;
  lastStyledClipId?: string | null;
  queuedClipIds: Set<string>;
  clipQueueStateById?: Map<string, ClipQueueState>;
  styleApplyFeedback?: string | null;
  onDismissStyleFeedback?: () => void;
  isBusy?: boolean;
  isQueuingBatch?: boolean;
  isBatchTranscribing?: boolean;
  batchTranscribeProgress?: string;
  workerAvailable?: boolean;
  onEditClip: (clipId: string) => void;
  onOpenReelsFeed: () => void;
  onAddToQueue: (clipId: string) => void;
  onQueueUnrendered?: () => void;
  onApplyStyleToAll?: (
    templateClip: GeneratedClip,
    respectOverrides: boolean,
    options?: { seedCaptionsFromOverlap?: boolean; queueReRender?: boolean }
  ) => void;
  onApplyBrandKit?: (kit: BrandKit, respectOverrides: boolean) => void;
  onTranscribeUncaptioned?: () => void;
  onCancelBatchTranscribe?: () => void;
  onMergeTwo?: (clipIdA: string, clipIdB: string) => void;
  onRemoveClip: (clipId: string) => void;
  onClearClips: () => void;
  onStatusMessage?: (msg: string) => void;
}

function summarizeFraming(clip: GeneratedClip): string {
  const s = clip.settings;
  if (s.aspectRatio === 'original') return 'Original';
  const evaluated = evaluateFramingAtTime(clip.startSec, s);
  const mode = evaluated.framingMode;
  const modeLabel =
    mode === 'letterbox'
      ? 'Full frame'
      : mode === 'blur-fit'
        ? 'Blur fit'
        : mode === 'split'
          ? 'Split screen'
          : 'Smart focus';
  return `${s.aspectRatio} ${modeLabel}`;
}

interface GeneratedClipCardProps {
  clip: GeneratedClip;
  canSelectForMerge: boolean;
  isSelected: boolean;
  isEditing: boolean;
  isQueued: boolean;
  queueState?: ClipQueueState;
  onToggleSelect: (id: string) => void;
  onEditClip: (id: string) => void;
  onAddToQueue: (id: string) => void;
  onRemoveClip: (id: string) => void;
}

const GeneratedClipCard = React.memo(function GeneratedClipCard({
  clip,
  canSelectForMerge,
  isSelected,
  isEditing,
  isQueued,
  queueState,
  onToggleSelect,
  onEditClip,
  onAddToQueue,
  onRemoveClip,
}: GeneratedClipCardProps) {
  const totalDur = clip.captionsAreAssembled
    ? Math.max(0, clip.endSec - clip.startSec)
    : computeClipAssembledDuration(clip);
  const captionCount = clip.captions.filter((c) => c.text.trim().length > 0).length;
  const isRenderCurrent = isClipRenderCurrent(clip);
  const isRenderStale =
    Boolean((clip.exportResult || clip.outputUrl) && !isRenderCurrent) || Boolean(clip.isDirty);
  const isRenderingNow = queueState?.status === 'rendering';
  const hasFailed = queueState?.status === 'error' && !clip.exportResult;
  const isReadyToDownload = Boolean(clip.exportResult && isRenderCurrent && !isQueued && !isRenderingNow);
  const originBadge = getClipOriginBadge(clip);

  const statusText = isRenderingNow
    ? `Rendering... ${queueState.progress}%`
    : hasFailed
      ? 'Needs attention'
      : isReadyToDownload && clip.exportResult
        ? `${originBadge.label} · ${formatBytes(clip.exportResult.size)}`
        : isRenderStale
          ? 'Edits saved — Re-export to update'
          : isQueued
            ? 'Waiting in queue'
            : 'Draft';

  const statusColorClass = isRenderingNow
    ? 'text-blue-700 font-medium'
    : hasFailed
      ? 'text-red-700 font-medium'
      : isReadyToDownload
        ? 'text-emerald-700 font-medium'
        : isRenderStale
          ? 'text-amber-700 font-medium'
          : 'text-slate-500';

  return (
    <article
      className={`rounded-xl border transition-colors flex flex-col justify-between overflow-hidden ${
        isSelected || isEditing
          ? 'border-blue-600 bg-blue-50/40'
          : 'border-slate-200 bg-white hover:border-slate-300'
      }`}
    >
      <div className="p-4 space-y-2.5 flex-1 min-h-0 flex flex-col">
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            {canSelectForMerge && (
              <input
                type="checkbox"
                checked={isSelected}
                onChange={() => onToggleSelect(clip.id)}
                aria-label={`Select ${clip.title} for merging`}
                className="mt-1 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 shrink-0 cursor-pointer"
              />
            )}
            <button
              type="button"
              onClick={() => onEditClip(clip.id)}
              className="text-left min-w-0 flex-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
            >
              <h3 className="text-sm font-semibold text-slate-900 leading-snug line-clamp-2">
                {clip.title}
              </h3>
            </button>
          </div>
          {clip.hasStyleOverride && (
            <span
              title="Keep override enabled — stays unchanged during Apply Style to All"
              className="text-slate-400 hover:text-blue-600 pt-0.5 shrink-0"
            >
              <Shield className="w-3.5 h-3.5" aria-hidden="true" />
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => onEditClip(clip.id)}
          className="text-left space-y-1.5 flex-1 flex flex-col justify-end focus-visible:outline-none"
        >
          <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
            <span className="font-mono text-slate-700">
              {clip.captionsAreAssembled
                ? `Merged · ${totalDur.toFixed(1)}s`
                : `${formatTimecode(clip.startSec)} – ${formatTimecode(clip.endSec)}`}
            </span>
            <span aria-hidden="true">·</span>
            <span>{summarizeFraming(clip)}</span>
            <span aria-hidden="true">·</span>
            <span className={captionCount === 0 ? 'text-amber-700' : ''}>
              {captionCount > 0 ? `${captionCount} captions` : 'No captions'}
            </span>
            {clip.insertions.length > 0 && !clip.captionsAreAssembled && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1">
                  <ImageIcon className="w-3 h-3 shrink-0" aria-hidden="true" />
                  {clip.insertions.length}
                </span>
              </>
            )}
          </div>

          <div
            className={`text-xs flex items-center gap-1.5 tabular-nums ${statusColorClass}`}
            title={originBadge.detail}
          >
            {isRenderingNow ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
            ) : isReadyToDownload ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : isRenderStale || hasFailed ? (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : null}
            <span className="truncate">{statusText}</span>
          </div>
        </button>
      </div>

      {isRenderingNow && (
        <div className="h-0.5 w-full bg-slate-100 shrink-0 overflow-hidden">
          <div
            className="h-full bg-blue-600 transition-all duration-150"
            style={{ width: `${Math.max(5, queueState.progress)}%` }}
          />
        </div>
      )}

      {/* One clear primary action per clip state + calm Edit / Remove */}
      <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between gap-2 bg-slate-50/50">
        {isRenderingNow ? (
          <div className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-blue-50 text-xs font-semibold text-blue-700 whitespace-nowrap tabular-nums">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
            <span>Rendering...</span>
          </div>
        ) : isReadyToDownload && clip.exportResult ? (
          <a
            key={`${clip.id}-rev-${clip.renderedRevision ?? clip.renderRevision ?? 1}`}
            href={
              appendRevisionCacheBuster(
                clip.exportResult.url,
                clip.renderedRevision ?? clip.renderRevision
              ) ?? clip.exportResult.url
            }
            download={clip.exportResult.filename}
            aria-label={`Download MP4 for ${clip.title}`}
            title={originBadge.detail}
            className="inline-flex items-center justify-center gap-1.5 h-8 px-3.5 rounded-lg bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Download MP4</span>
          </a>
        ) : (
          <button
            type="button"
            onClick={() => onAddToQueue(clip.id)}
            className={`inline-flex items-center justify-center gap-1.5 h-8 px-3.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              isRenderStale
                ? 'bg-amber-600 text-white hover:bg-amber-700'
                : isQueued
                  ? 'border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                  : 'bg-slate-900 text-white hover:bg-slate-800'
            }`}
            title={
              isQueued
                ? 'Already queued — click to update with latest edits'
                : isRenderStale
                  ? 'Re-export to save your latest edits into the MP4'
                  : 'Add clip to export queue'
            }
          >
            <ListPlus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{isQueued ? 'Queued' : 'Export Video'}</span>
          </button>
        )}

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onEditClip(clip.id)}
            className="inline-flex items-center justify-center gap-1 h-8 px-2.5 rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-200/60 transition-colors whitespace-nowrap shrink-0"
          >
            <Pencil className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Edit</span>
          </button>
          <button
            type="button"
            onClick={() => onRemoveClip(clip.id)}
            aria-label={`Remove ${clip.title}`}
            title="Remove clip"
            className="inline-flex items-center justify-center h-8 w-8 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </article>
  );
});

export const GeneratedClipsList = React.memo(function GeneratedClipsList({
  clips,
  activeClipId,
  lastStyledClipId,
  queuedClipIds,
  clipQueueStateById,
  styleApplyFeedback,
  onDismissStyleFeedback,
  isBusy = false,
  isQueuingBatch = false,
  isBatchTranscribing = false,
  batchTranscribeProgress = '',
  workerAvailable = false,
  onEditClip,
  onOpenReelsFeed,
  onAddToQueue,
  onQueueUnrendered,
  onApplyStyleToAll,
  onApplyBrandKit,
  onTranscribeUncaptioned,
  onCancelBatchTranscribe,
  onMergeTwo,
  onRemoveClip,
  onClearClips,
  onStatusMessage,
}: GeneratedClipsListProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showStylePanel, setShowStylePanel] = useState(false);
  const [showBatchQa, setShowBatchQa] = useState(false);
  const [brandKits, setBrandKits] = useState<BrandKit[]>(() => loadBrandKits());
  const [newKitName, setNewKitName] = useState('');
  const [templateClipId, setTemplateClipId] = useState<string>('');
  const [respectOverrides, setRespectOverrides] = useState(true);
  const [seedCaptionsFromOverlap, setSeedCaptionsFromOverlap] = useState(false);
  const [queueReRenderAfterApply, setQueueReRenderAfterApply] = useState(true);

  const [downloadMode, setDownloadMode] = useState<DownloadMode>('zip');
  const [bulkPhase, setBulkPhase] = useState<'idle' | 'zipping' | 'staggered'>('idle');
  const [bulkProgressText, setBulkProgressText] = useState('');
  const [bulkNotice, setBulkNotice] = useState<string | null>(null);
  const bulkAbortRef = useRef<AbortController | null>(null);
  const pendingFallbackEntriesRef = useRef<StoreZipEntry[] | null>(null);

  useEffect(() => {
    return () => {
      bulkAbortRef.current?.abort();
    };
  }, []);

  const validSelected = useMemo(
    () => selectedIds.filter((id) => clips.some((c) => c.id === id)),
    [clips, selectedIds]
  );

  const readyClips = useMemo(
    () =>
      clips.filter(
        (c) => isClipRenderCurrent(c) && !queuedClipIds.has(c.id)
      ),
    [clips, queuedClipIds]
  );
  const unrenderedCount = clips.length - readyClips.length;
  const staleReadyCount = useMemo(
    () =>
      clips.filter(
        (c) => Boolean(c.exportResult?.url) && !isClipRenderCurrent(c)
      ).length,
    [clips]
  );
  const totalReadyBytes = useMemo(
    () => readyClips.reduce((sum, c) => sum + (c.exportResult?.size ?? 0), 0),
    [readyClips]
  );
  const exceedsZipCap = totalReadyBytes > MAX_ZIP_BYTES;

  const resolvedTemplateClip = useMemo(() => {
    if (templateClipId) {
      const found = clips.find((c) => c.id === templateClipId);
      if (found) return found;
    }
    if (lastStyledClipId) {
      const found = clips.find((c) => c.id === lastStyledClipId);
      if (found) return found;
    }
    return clips[0] ?? null;
  }, [clips, lastStyledClipId, templateClipId]);

  const templateSummary = useMemo(
    () =>
      resolvedTemplateClip
        ? summarizeStyleTemplate(extractClipStyleTemplate(resolvedTemplateClip))
        : '',
    [resolvedTemplateClip]
  );

  const overrideCount = useMemo(
    () =>
      clips.filter((c) => c.id !== resolvedTemplateClip?.id && c.hasStyleOverride).length,
    [clips, resolvedTemplateClip]
  );

  const uncaptionedCount = useMemo(
    () =>
      clips.filter(
        (c) => !c.captionsAreAssembled && !c.captions.some((l) => l.text.trim().length > 0)
      ).length,
    [clips]
  );

  const templateHasCaptions = useMemo(
    () =>
      Boolean(
        resolvedTemplateClip?.captions.some((l) => l.text.trim().length > 0)
      ),
    [resolvedTemplateClip]
  );

  const batchQaReport = useMemo(
    () => runBatchQaCheck(clips, { workerAvailable }),
    [clips, workerAvailable]
  );

  const toggleSelect = useCallback(
    (id: string) => {
      setSelectedIds((prev) => {
        const cleaned = prev.filter((x) => clips.some((c) => c.id === x));
        if (cleaned.includes(id)) return cleaned.filter((x) => x !== id);
        if (cleaned.length >= 2) return [cleaned[1], id];
        return [...cleaned, id];
      });
    },
    [clips]
  );

  const handleMergeClick = () => {
    if (!onMergeTwo || validSelected.length !== 2) return;
    const ordered = clips
      .filter((c) => validSelected.includes(c.id))
      .map((c) => c.id);
    if (ordered.length === 2) {
      onMergeTwo(ordered[0], ordered[1]);
      setSelectedIds([]);
    }
  };

  const executeStaggered = useCallback(
    async (entries: StoreZipEntry[], reason?: string) => {
      bulkAbortRef.current?.abort();
      const controller = new AbortController();
      bulkAbortRef.current = controller;
      setBulkPhase('staggered');
      setBulkNotice(reason ?? null);
      setBulkProgressText(`Staggered 0/${entries.length}`);
      try {
        const count = await runStaggeredDownloads(entries, {
          signal: controller.signal,
          onProgress: (idx, total) => {
            setBulkProgressText(`Downloading ${idx}/${total} (1.5s gap)`);
          },
        });
        if (controller.signal.aborted) {
          setBulkNotice(`Staggered download stopped after ${count}/${entries.length} clip(s).`);
        } else {
          const msg = `Downloaded ${count} clip(s) using staggered 1.5s fallback.`;
          setBulkNotice(reason ? `${reason} ${msg}` : msg);
          onStatusMessage?.(msg);
        }
      } finally {
        if (bulkAbortRef.current === controller) bulkAbortRef.current = null;
        setBulkPhase('idle');
        setBulkProgressText('');
        pendingFallbackEntriesRef.current = null;
      }
    },
    [onStatusMessage]
  );

  const handleDownloadAll = useCallback(async () => {
    if (bulkPhase !== 'idle' || readyClips.length === 0) return;

    const entries: StoreZipEntry[] = readyClips.map((c) => ({
      filename: c.exportResult!.filename,
      url: c.exportResult!.url,
      expectedSize: c.exportResult!.size,
    }));

    pendingFallbackEntriesRef.current = entries;
    setBulkNotice(null);

    if (downloadMode === 'staggered') {
      await executeStaggered(entries);
      return;
    }

    if (totalReadyBytes > MAX_ZIP_BYTES) {
      await executeStaggered(
        entries,
        `Ready clips total ${formatBytes(totalReadyBytes)} (>350 MB limit) — auto-switched to staggered 1.5s downloads.`
      );
      return;
    }

    const controller = new AbortController();
    bulkAbortRef.current = controller;
    setBulkPhase('zipping');
    setBulkProgressText(`Preparing ZIP (${entries.length} clips)...`);

    try {
      const { blob, totalBytes, fileCount } = await buildStoreZipBlob(entries, {
        maxBytes: MAX_ZIP_BYTES,
        signal: controller.signal,
        onProgress: (p) => {
          setBulkProgressText(
            `Preparing ZIP ${p.index}/${p.total} · ${formatBytes(p.bytesAdded)}`
          );
        },
      });
      const stamp = new Date().toISOString().slice(0, 10);
      triggerBlobDownload(blob, `clipcut-clips-${fileCount}-${stamp}.zip`);
      const doneMsg = `ZIP ready to download (${fileCount} clip${fileCount === 1 ? '' : 's'}, ${formatBytes(totalBytes)}).`;
      setBulkNotice(doneMsg);
      onStatusMessage?.(doneMsg);
    } catch (err) {
      if (err instanceof ZipLimitExceededError) {
        await executeStaggered(
          entries,
          `Files exceed 350 MB — downloading one by one instead.`
        );
        return;
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        setBulkNotice('ZIP canceled — try downloading one by one instead.');
        onStatusMessage?.('ZIP download canceled');
      } else {
        const msg = err instanceof Error ? err.message : 'ZIP failed';
        setBulkNotice(`ZIP did not finish (${msg}) — try downloading one by one.`);
        onStatusMessage?.(`ZIP failed: ${msg}`);
      }
    } finally {
      if (bulkAbortRef.current === controller) bulkAbortRef.current = null;
      setBulkPhase('idle');
      setBulkProgressText('');
    }
  }, [bulkPhase, downloadMode, executeStaggered, onStatusMessage, readyClips, totalReadyBytes]);

  const handleCancelBulk = () => {
    bulkAbortRef.current?.abort();
  };

  const handleSwitchToStaggeredDuringZip = () => {
    const entries = pendingFallbackEntriesRef.current;
    bulkAbortRef.current?.abort();
    if (entries && entries.length > 0) {
      void executeStaggered(entries, 'Switched from ZIP to staggered 1.5s downloads.');
    }
  };

  const canSelectForMerge = Boolean(onMergeTwo && clips.length >= 2);

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Film className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-slate-900">Generated Clips</h2>
            {clips.length > 0 && (
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                ({clips.length} · {readyClips.length} ready)
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            Click any clip to edit framing, captions, emojis, and cutaways — or check any 2 clips to merge them.
          </p>
        </div>

        {clips.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {onMergeTwo && clips.length >= 2 && (
              <button
                type="button"
                disabled={isBusy || validSelected.length !== 2}
                onClick={handleMergeClick}
                className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 tabular-nums"
              >
                <Merge className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Merge Selected ({validSelected.length}/2)</span>
              </button>
            )}

            {/* Reels Feed placed directly beside Merge Selected */}
            <button
              type="button"
              onClick={onOpenReelsFeed}
              className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-blue-200 bg-blue-50 text-xs font-semibold text-blue-700 hover:bg-blue-100/80 transition-colors whitespace-nowrap shrink-0"
            >
              <PlaySquare className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Reels Feed</span>
            </button>

            {onApplyStyleToAll && clips.length >= 2 && (
              <button
                type="button"
                onClick={() => setShowStylePanel((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  showStylePanel
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                }`}
              >
                <Paintbrush className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Apply Style to All</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClearClips}
              className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-red-600 transition-colors whitespace-nowrap shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Clear List</span>
            </button>
          </div>
        )}
      </div>

      {/* Bulk Summary & Actions Bar (plain-English copy, calm hierarchy) */}
      {clips.length > 0 && (
        <div className="w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums min-w-0">
            <span className="font-medium text-slate-800 whitespace-nowrap">
              {formatExportCountSummary(
                readyClips.length,
                Math.max(0, unrenderedCount - staleReadyCount),
                staleReadyCount
              )}
            </span>
            {readyClips.length > 0 && (
              <>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span className="text-slate-500 whitespace-nowrap">{formatBytes(totalReadyBytes)}</span>
              </>
            )}
            {exceedsZipCap && readyClips.length > 0 && (
              <span className="text-amber-700 font-medium whitespace-nowrap">
                · Downloads one by one (&gt;350 MB)
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
            <button
              type="button"
              onClick={() => setShowBatchQa((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap tabular-nums ${
                batchQaReport.errorCount > 0
                  ? 'border-red-200 bg-red-50 text-red-800 hover:bg-red-100'
                  : batchQaReport.warnCount > 0
                    ? 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
              }`}
              title="Check clips for clipped heads, black frames, or missing captions before downloading"
            >
              {batchQaReport.errorCount > 0 ? (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
              )}
              <span>
                Batch QA
                {batchQaReport.issues.length > 0 ? ` (${batchQaReport.issues.length})` : ''}
              </span>
            </button>

            {onQueueUnrendered && unrenderedCount > 0 && (
              <button
                type="button"
                disabled={isQueuingBatch}
                onClick={onQueueUnrendered}
                className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap tabular-nums"
              >
                {isQueuingBatch ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                ) : (
                  <ListPlus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>Export Pending ({unrenderedCount})</span>
              </button>
            )}

            <select
              aria-label="Download method"
              value={downloadMode}
              disabled={bulkPhase !== 'idle'}
              onChange={(e) => setDownloadMode(e.target.value as DownloadMode)}
              className="h-8 max-w-full min-w-0 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 disabled:opacity-50"
            >
              <option value="zip">Download as ZIP</option>
              <option value="staggered">One by one</option>
            </select>

            {bulkPhase === 'idle' ? (
              <button
                type="button"
                disabled={readyClips.length === 0}
                onClick={() => void handleDownloadAll()}
                className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed transition-colors whitespace-nowrap tabular-nums"
              >
                {downloadMode === 'zip' ? (
                  <Archive className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>Download All ({readyClips.length})</span>
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <span className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-emerald-200 bg-emerald-50 text-xs font-medium text-emerald-800 whitespace-nowrap tabular-nums">
                  <Loader2 className="w-3 h-3 animate-spin shrink-0" aria-hidden="true" />
                  <span>{bulkProgressText}</span>
                </span>
                {bulkPhase === 'zipping' && (
                  <button
                    type="button"
                    onClick={handleSwitchToStaggeredDuringZip}
                    className="h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                  >
                    One by one
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCancelBulk}
                  aria-label="Cancel bulk download"
                  className="inline-flex items-center justify-center h-8 w-8 rounded-lg border border-red-300 bg-white text-red-700 hover:bg-red-50 shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {showBatchQa && clips.length > 0 && (
        <div className="rounded-lg border border-slate-300 bg-slate-50 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold text-slate-900">
              Pre-Export Batch QA · {batchQaReport.checkedCount} checked · {batchQaReport.errorCount} blocker(s) · {batchQaReport.warnCount} warning(s)
            </div>
            <button
              type="button"
              onClick={() => setShowBatchQa(false)}
              aria-label="Close Batch QA report"
              className="p-0.5 text-slate-400 hover:text-slate-700"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {batchQaReport.issues.length === 0 ? (
            <p className="text-xs text-emerald-700">
              All clips pass headroom, safe-margin, caption, and revision checks. Ready for bulk download.
            </p>
          ) : (
            <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
              {batchQaReport.issues.map((issue, idx) => (
                <button
                  key={`${issue.clipId}-${issue.code}-${idx}`}
                  type="button"
                  onClick={() => onEditClip(issue.clipId)}
                  className={`w-full text-left flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-md border text-[11px] transition-colors ${
                    issue.severity === 'error'
                      ? 'border-red-200 bg-red-50/80 text-red-900 hover:bg-red-100/70'
                      : 'border-amber-200 bg-amber-50/80 text-amber-900 hover:bg-amber-100/70'
                  }`}
                >
                  <span className="min-w-0">
                    <strong className="font-semibold">{issue.clipTitle}:</strong> {issue.message}
                  </span>
                  <span className="font-semibold underline shrink-0">Fix</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {bulkNotice && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-700">
          <span>{bulkNotice}</span>
          <button
            type="button"
            onClick={() => setBulkNotice(null)}
            aria-label="Dismiss download notice"
            className="text-slate-400 hover:text-slate-700 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {isBatchTranscribing && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border border-blue-200 bg-blue-50 text-xs text-blue-800">
          <span className="inline-flex items-center gap-2 min-w-0">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
            <span className="truncate">{batchTranscribeProgress || 'Transcribing uncaptioned clips...'}</span>
          </span>
          {onCancelBatchTranscribe && (
            <button
              type="button"
              onClick={onCancelBatchTranscribe}
              className="h-7 px-2.5 rounded border border-blue-300 bg-white text-[11px] font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap"
            >
              Cancel
            </button>
          )}
        </div>
      )}

      {styleApplyFeedback && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-900">
          <span>{styleApplyFeedback}</span>
          {onDismissStyleFeedback && (
            <button
              type="button"
              onClick={onDismissStyleFeedback}
              aria-label="Dismiss style notice"
              className="text-amber-600 hover:text-amber-900 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Apply Style to All inline drawer */}
      {showStylePanel && resolvedTemplateClip && onApplyStyleToAll && (
        <div className="rounded-lg border border-slate-300 bg-slate-50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-slate-900">
                Apply Style to All Generated Clips
              </h3>
              <p className="text-[11px] text-slate-500">
                Copies framing style, vertical position, platform safe margins, and caption look (font, size, colors, and placement). Existing transcripts and cutaways stay untouched.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowStylePanel(false)}
              aria-label="Close style panel"
              className="p-1 text-slate-400 hover:text-slate-700"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
            <label className="text-[11px] font-semibold text-slate-700 shrink-0">
              Template clip:
            </label>
            <select
              value={resolvedTemplateClip.id}
              onChange={(e) => setTemplateClipId(e.target.value)}
              className="h-8 px-2.5 rounded-md border border-slate-300 bg-white text-xs text-slate-800 flex-1 max-w-md min-w-0"
            >
              {clips.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </div>

          <div className="text-[11px] font-mono text-slate-700 bg-white border border-slate-200 rounded-md px-3 py-2 break-words">
            {templateSummary}
          </div>

          {onApplyBrandKit && (
            <div className="rounded-md border border-slate-200 bg-white p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-800">
                  <Bookmark className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                  <span>Reusable Brand Kits</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newKitName}
                    onChange={(e) => setNewKitName(e.target.value)}
                    placeholder="Kit name..."
                    className="h-7 px-2 rounded border border-slate-300 text-[11px] w-32"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const extracted = extractBrandKitFromClip(
                        resolvedTemplateClip,
                        newKitName,
                        DEFAULT_CAPTION_STYLE
                      );
                      setBrandKits(saveCustomBrandKit(extracted));
                      setNewKitName('');
                    }}
                    className="h-7 px-2.5 rounded border border-slate-300 bg-slate-50 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                  >
                    Save Kit
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {brandKits.map((kit) => (
                  <button
                    key={kit.id}
                    type="button"
                    onClick={() => onApplyBrandKit(kit, respectOverrides)}
                    className="h-7 px-2.5 rounded-md border border-blue-200 bg-blue-50/70 text-[11px] font-medium text-blue-800 hover:bg-blue-100 whitespace-nowrap"
                    title={`${kit.fontFamily} · ${kit.captionPreset} · Color: ${kit.lutPreset}${kit.loudnessNormalize ? ' · Balanced audio' : ''}`}
                  >
                    {kit.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={respectOverrides}
                onChange={(e) => setRespectOverrides(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 shrink-0"
              />
              <span>
                Keep per-clip custom overrides intact
                {overrideCount > 0 ? ` (${overrideCount} protected)` : ''}
              </span>
            </label>

            <label
              className={`flex items-start gap-2 text-xs select-none ${
                templateHasCaptions ? 'text-slate-700 cursor-pointer' : 'text-slate-400 cursor-not-allowed'
              }`}
            >
              <input
                type="checkbox"
                disabled={!templateHasCaptions}
                checked={seedCaptionsFromOverlap && templateHasCaptions}
                onChange={(e) => setSeedCaptionsFromOverlap(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 shrink-0 disabled:opacity-50"
              />
              <span>
                Copy/seed captions from source time overlap into uncaptioned clips only
                {!templateHasCaptions
                  ? ' (select a transcribed template clip first)'
                  : ''}
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={queueReRenderAfterApply}
                onChange={(e) => setQueueReRenderAfterApply(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 shrink-0"
              />
              <span>
                Queue updated clips for re-export so downloaded MP4s stay up to date
              </span>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1 border-t border-slate-200">
            <div className="flex flex-wrap items-center gap-2">
              {uncaptionedCount > 0 ? (
                <span className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-0.5 tabular-nums">
                  {uncaptionedCount} clip{uncaptionedCount === 1 ? '' : 's'} with no captions
                </span>
              ) : (
                <span className="text-[11px] font-medium text-emerald-700">
                  All clips have captions
                </span>
              )}

              {onTranscribeUncaptioned && uncaptionedCount > 0 && !isBatchTranscribing && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={onTranscribeUncaptioned}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-blue-300 bg-blue-50 text-xs font-semibold text-blue-700 hover:bg-blue-100/80 disabled:opacity-45 whitespace-nowrap tabular-nums"
                >
                  <Mic className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Add Captions ({uncaptionedCount})</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {queueReRenderAfterApply ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyStyleToAll(resolvedTemplateClip, respectOverrides, {
                        seedCaptionsFromOverlap: seedCaptionsFromOverlap && templateHasCaptions,
                        queueReRender: false,
                      });
                      setShowStylePanel(false);
                    }}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                  >
                    <span>Apply Style Only</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyStyleToAll(resolvedTemplateClip, respectOverrides, {
                        seedCaptionsFromOverlap: seedCaptionsFromOverlap && templateHasCaptions,
                        queueReRender: true,
                      });
                      setShowStylePanel(false);
                    }}
                    className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-blue-600 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap"
                  >
                    <Paintbrush className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      Apply &amp; Re-export (
                      {Math.max(
                        0,
                        clips.length - 1 - (respectOverrides ? overrideCount : 0)
                      )}
                      )
                    </span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyStyleToAll(resolvedTemplateClip, respectOverrides, {
                        seedCaptionsFromOverlap: seedCaptionsFromOverlap && templateHasCaptions,
                        queueReRender: false,
                      });
                      setShowStylePanel(false);
                    }}
                    className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
                  >
                    <Paintbrush className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      Apply to{' '}
                      {Math.max(
                        0,
                        clips.length - 1 - (respectOverrides ? overrideCount : 0)
                      )}{' '}
                      Clip{clips.length - 1 - (respectOverrides ? overrideCount : 0) === 1 ? '' : 's'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyStyleToAll(resolvedTemplateClip, respectOverrides, {
                        seedCaptionsFromOverlap: seedCaptionsFromOverlap && templateHasCaptions,
                        queueReRender: true,
                      });
                      setShowStylePanel(false);
                    }}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-blue-300 bg-blue-50 text-xs font-semibold text-blue-700 hover:bg-blue-100 whitespace-nowrap"
                  >
                    <span>Apply &amp; Re-export</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {clips.length === 0 ? (
        <div className="py-5 px-4 rounded-lg border border-dashed border-slate-300 bg-slate-50/70 text-xs text-slate-500">
          No generated clips yet. Run <strong className="text-slate-700">Auto-Generate Clips</strong> above, detect AI Key Moments, or click <strong className="text-slate-700">Save to Clips</strong> from the trim controls.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {clips.map((clip) => (
            <GeneratedClipCard
              key={clip.id}
              clip={clip}
              canSelectForMerge={canSelectForMerge}
              isSelected={validSelected.includes(clip.id)}
              isEditing={activeClipId === clip.id}
              isQueued={queuedClipIds.has(clip.id)}
              queueState={clipQueueStateById?.get(clip.id)}
              onToggleSelect={toggleSelect}
              onEditClip={onEditClip}
              onAddToQueue={onAddToQueue}
              onRemoveClip={onRemoveClip}
            />
          ))}
        </div>
      )}
    </section>
  );
});
