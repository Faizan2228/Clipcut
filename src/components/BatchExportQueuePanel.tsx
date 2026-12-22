import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  Merge,
  Pencil,
  Play,
  Trash2,
  X,
} from 'lucide-react';
import type { ClipResult } from '../hooks/useFfmpegClipper';
import type {
  CaptionLine,
  CaptionStyleSettings,
  ClipInsertionPosition,
  SequenceItem,
} from '../types/studio';
import { evaluateFramingAtTime, type ExportSettings } from '../utils/exportPresets';
import { formatBytes, formatTimecode } from '../utils/time';
import { describeErrorForUser } from '../utils/userMessages';

export interface BatchQueueItem {
  id: string;
  clipId?: string;
  title: string;
  startSec: number;
  endSec: number;
  settingsSnapshot: ExportSettings;
  sequenceItems?: SequenceItem[];
  insertionPlacement?: ClipInsertionPosition;
  duckUnderlyingAudio?: boolean;
  captions?: CaptionLine[];
  burnCaptions?: boolean;
  captionsAreAssembled?: boolean;
  trimIntroSec?: number;
  captionsOffsetAppliedSec?: number;
  captionStyle?: CaptionStyleSettings;
  status: 'pending' | 'rendering' | 'done' | 'error';
  progress: number;
  result?: ClipResult;
  error?: string;
  isOutdated?: boolean;
}

interface BatchExportQueuePanelProps {
  items: BatchQueueItem[];
  isProcessing: boolean;
  hasVideo: boolean;
  onStartBatch: () => void;
  onStopBatch: () => void;
  onEditItem?: (item: BatchQueueItem) => void;
  onMergeTwo?: (idA: string, idB: string) => void;
  onRemoveItem: (id: string) => void;
  onClearQueue: () => void;
}

function summarizeSnapshotFraming(settings: ExportSettings): string {
  const fmt = settings.format.toUpperCase();
  const res = settings.resolution === 'original' ? 'Orig' : settings.resolution;
  if (settings.aspectRatio === 'original') {
    return `Original · ${res} ${fmt}`;
  }
  const refTime = settings.framingSegments[0]?.startSec ?? 0;
  const evaluated = evaluateFramingAtTime(refTime, settings);
  const modeText =
    evaluated.framingMode === 'letterbox'
      ? 'Fit (Black Bars)'
      : evaluated.framingMode === 'blur-fit'
        ? 'Blur-Fit'
        : evaluated.framingMode === 'split'
          ? `Split ${evaluated.topFocusX}/${evaluated.bottomFocusX}`
          : `Smart Focus ${evaluated.focusX}%`;
  return `${settings.aspectRatio} ${modeText} · ${res} ${fmt}`;
}

export const BatchExportQueuePanel = React.memo(function BatchExportQueuePanel({
  items,
  isProcessing,
  hasVideo,
  onStartBatch,
  onStopBatch,
  onEditItem,
  onMergeTwo,
  onRemoveItem,
  onClearQueue,
}: BatchExportQueuePanelProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  if (items.length === 0) return null;

  const validSelected = selectedIds.filter((id) => items.some((it) => it.id === id));
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const cleaned = prev.filter((x) => items.some((it) => it.id === x));
      if (cleaned.includes(id)) {
        return cleaned.filter((x) => x !== id);
      }
      if (cleaned.length >= 2) {
        return [cleaned[1], id];
      }
      return [...cleaned, id];
    });
  };

  const handleMergeClick = () => {
    if (!onMergeTwo || validSelected.length !== 2) return;
    // Merge in queue order so sequence matches visual order
    const ordered = items
      .filter((it) => validSelected.includes(it.id))
      .map((it) => it.id);
    if (ordered.length === 2) {
      onMergeTwo(ordered[0], ordered[1]);
      setSelectedIds([]);
    }
  };

  const doneCount = items.filter((item) => item.status === 'done').length;
  const renderingCount = items.filter((item) => item.status === 'rendering').length;
  const pendingCount = items.filter(
    (item) => item.status === 'pending' || item.status === 'error'
  ).length;
  const canStart = hasVideo && pendingCount > 0 && !isProcessing;
  const canMerge = Boolean(onMergeTwo && hasVideo && validSelected.length === 2 && !isProcessing);

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-0.5 min-w-0">
          <h2 className="text-sm font-semibold text-slate-900">Export Queue</h2>
          <p className="text-xs text-slate-500 tabular-nums">
            {doneCount} ready to download
            {renderingCount > 0 ? ` · ${renderingCount} rendering` : ''}
            {pendingCount > 0 ? ` · ${pendingCount} waiting` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onMergeTwo && items.length >= 2 && (
            <button
              type="button"
              disabled={!canMerge}
              onClick={handleMergeClick}
              className="inline-flex items-center gap-1.5 px-3 h-9 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 tabular-nums"
              title="Select any 2 clips in the queue to normalize and merge them into one video"
            >
              <Merge className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>
                Merge Selected ({validSelected.length}/2)
              </span>
            </button>
          )}

          {isProcessing ? (
            <>
              <div className="inline-flex items-center gap-2 px-3.5 h-9 rounded-lg border border-blue-200 bg-blue-50 text-xs font-semibold text-blue-700 whitespace-nowrap shrink-0 tabular-nums">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                <span>
                  Exporting ({doneCount}/{items.length})
                </span>
              </div>
              <button
                type="button"
                onClick={onStopBatch}
                className="inline-flex items-center gap-1.5 px-3.5 h-9 rounded-lg border border-red-300 bg-white text-xs font-semibold text-red-700 hover:bg-red-50 transition-colors whitespace-nowrap shrink-0"
              >
                <X className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Cancel Batch</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={!canStart}
              onClick={onStartBatch}
              className="inline-flex items-center gap-2 px-4 h-9 rounded-lg bg-blue-600 text-xs font-semibold text-white hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Export All ({pendingCount})</span>
            </button>
          )}

          <button
            type="button"
            disabled={isProcessing}
            onClick={onClearQueue}
            className="inline-flex items-center gap-1.5 px-3 h-9 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Clear Queue</span>
          </button>
        </div>
      </div>

      <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
        {items.map((item, idx) => {
          const span = Math.max(0, item.endSec - item.startSec);
          const fmtLabel = item.settingsSnapshot.format.toUpperCase();
          const isSelected = validSelected.includes(item.id);
          return (
            <div
              key={item.id}
              className={`px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                isSelected ? 'bg-blue-50/60' : 'bg-white'
              }`}
            >
              <div className="flex items-start gap-3 min-w-0 flex-1">
                {onMergeTwo && items.length >= 2 && (
                  <input
                    type="checkbox"
                    checked={isSelected}
                    disabled={isProcessing}
                    onChange={() => toggleSelect(item.id)}
                    aria-label={`Select ${item.title} for merging`}
                    className="mt-1 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 shrink-0 cursor-pointer disabled:opacity-40"
                  />
                )}
                <button
                  type="button"
                  onClick={() => onEditItem?.(item)}
                  className="text-left min-w-0 space-y-0.5 flex-1 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
                >
                  <div className="text-sm font-medium text-slate-900 truncate">
                    {idx + 1}. {item.title}
                  </div>
                  <div className="text-xs font-mono text-slate-500 tabular-nums">
                    {item.captionsAreAssembled
                      ? `Merged · ${item.sequenceItems?.length ?? 0} segs · ${span.toFixed(1)}s`
                      : item.sequenceItems && item.sequenceItems.length > 0
                        ? `Spliced · ${item.sequenceItems.length} segs · ${span.toFixed(1)}s`
                        : `${formatTimecode(item.startSec)} – ${formatTimecode(item.endSec)} · ${span.toFixed(1)}s`}{' '}
                    · {summarizeSnapshotFraming(item.settingsSnapshot)}
                    {item.burnCaptions && item.captions && item.captions.some((c) => c.text.trim())
                      ? ` · ${item.captions.filter((c) => c.text.trim()).length} cap`
                      : ''}
                  </div>
                  {item.status === 'error' && item.error && (() => {
                    const friendly = describeErrorForUser(item.error);
                    return (
                      <p className="text-xs text-red-700" title={item.error}>
                        <span className="font-semibold">{friendly.title}.</span> {friendly.reason}
                      </p>
                    );
                  })()}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {onEditItem && (
                  <button
                    type="button"
                    disabled={isProcessing && item.status === 'rendering'}
                    onClick={() => onEditItem(item)}
                    className="inline-flex items-center gap-1 px-2.5 h-7 rounded-md border border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-700 hover:border-blue-200 disabled:opacity-40 transition-colors whitespace-nowrap"
                  >
                    <Pencil className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span>Edit</span>
                  </button>
                )}

                {item.status === 'pending' && (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
                    <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                    <span>Waiting</span>
                  </span>
                )}

                {item.status === 'rendering' && (
                  <div className="flex items-center gap-2.5 min-w-[140px]">
                    <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin shrink-0" aria-hidden="true" />
                    <div className="flex-1 space-y-1">
                      <div className="text-xs font-medium text-blue-700 tabular-nums">
                        Rendering... {item.progress}%
                      </div>
                      <div className="h-1.5 w-24 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-blue-600 transition-all duration-150"
                          style={{ width: `${Math.max(5, item.progress)}%` }}
                        />
                      </div>
                    </div>
                  </div>
                )}

                {item.status === 'done' && item.result && (
                  <div className="flex items-center gap-2.5">
                    {item.isOutdated ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Edits saved — Re-export to update</span>
                      </span>
                    ) : (
                      <>
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 tabular-nums whitespace-nowrap">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>Ready · {formatBytes(item.result.size)}</span>
                        </span>
                        <a
                          href={item.result.url}
                          download={item.result.filename}
                          className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>Download {fmtLabel}</span>
                        </a>
                      </>
                    )}
                  </div>
                )}

                {item.status === 'error' && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-red-700 whitespace-nowrap">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Needs retry</span>
                  </span>
                )}

                <button
                  type="button"
                  disabled={isProcessing && item.status === 'rendering'}
                  onClick={() => onRemoveItem(item.id)}
                  aria-label={`Remove ${item.title} from queue`}
                  title="Remove from queue"
                  className="p-1.5 rounded-lg border border-slate-200 text-slate-400 hover:text-red-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
});
