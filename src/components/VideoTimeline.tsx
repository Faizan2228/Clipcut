import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { clamp, formatShortTime, formatTimecode, roundSeconds } from '../utils/time';

interface VideoTimelineProps {
  duration: number;
  currentTime: number;
  startTime: number;
  endTime: number;
  isPlayingSegment: boolean;
  disabled?: boolean;
  onStartChange: (nextStart: number) => void;
  onEndChange: (nextEnd: number) => void;
  onSeek: (time: number) => void;
  onTogglePlaySegment: () => void;
}

type DragTarget = 'start' | 'end' | 'playhead' | null;

const MIN_CLIP_GAP = 0.1;

export const VideoTimeline = React.memo(function VideoTimeline({
  duration,
  currentTime,
  startTime,
  endTime,
  isPlayingSegment,
  disabled = false,
  onStartChange,
  onEndChange,
  onSeek,
  onTogglePlaySegment,
}: VideoTimelineProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragTarget, setDragTarget] = useState<DragTarget>(null);

  const safeStart = Number.isFinite(startTime) ? clamp(startTime, 0, duration) : 0;
  const safeEnd = Number.isFinite(endTime) ? clamp(endTime, 0, duration) : duration;

  const getTimeFromClientX = useCallback(
    (clientX: number): number => {
      const track = trackRef.current;
      if (!track || duration <= 0) return 0;
      const rect = track.getBoundingClientRect();
      const ratio = clamp((clientX - rect.left) / Math.max(rect.width, 1), 0, 1);
      return roundSeconds(ratio * duration);
    },
    [duration]
  );

  const applyDragAtClientX = useCallback(
    (target: DragTarget, clientX: number) => {
      if (!target || duration <= 0) return;
      const time = getTimeFromClientX(clientX);

      if (target === 'start') {
        const maxStart = Math.max(0, roundSeconds(safeEnd - MIN_CLIP_GAP));
        const nextStart = clamp(time, 0, maxStart);
        onStartChange(nextStart);
        onSeek(nextStart);
      } else if (target === 'end') {
        const minEnd = Math.min(duration, roundSeconds(safeStart + MIN_CLIP_GAP));
        const nextEnd = clamp(time, minEnd, duration);
        onEndChange(nextEnd);
        onSeek(nextEnd);
      } else if (target === 'playhead') {
        onSeek(time);
      }
    },
    [duration, getTimeFromClientX, onEndChange, onSeek, onStartChange, safeEnd, safeStart]
  );

  useEffect(() => {
    if (!dragTarget) return;

    const handlePointerMove = (event: PointerEvent) => {
      applyDragAtClientX(dragTarget, event.clientX);
    };

    const handlePointerUp = () => {
      setDragTarget(null);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [applyDragAtClientX, dragTarget]);

  const startPercent = duration > 0 ? clamp((safeStart / duration) * 100, 0, 100) : 0;
  const endPercent = duration > 0 ? clamp((safeEnd / duration) * 100, 0, 100) : 100;
  const playheadPercent = duration > 0 ? clamp((currentTime / duration) * 100, 0, 100) : 0;

  const ticks = useMemo(() => {
    if (duration <= 0) return [];
    return [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
      ratio,
      label: formatShortTime(duration * ratio),
    }));
  }, [duration]);

  const handleMarkerKeyDown = (
    marker: 'start' | 'end',
    event: React.KeyboardEvent<HTMLDivElement>
  ) => {
    if (disabled || duration <= 0) return;
    const step = event.shiftKey ? 2 : 0.5;
    let delta = 0;
    if (event.key === 'ArrowLeft') delta = -step;
    if (event.key === 'ArrowRight') delta = step;
    if (delta === 0) return;

    event.preventDefault();
    if (marker === 'start') {
      const next = roundSeconds(clamp(safeStart + delta, 0, Math.max(0, safeEnd - MIN_CLIP_GAP)));
      onStartChange(next);
      onSeek(next);
    } else {
      const next = roundSeconds(
        clamp(safeEnd + delta, Math.min(duration, safeStart + MIN_CLIP_GAP), duration)
      );
      onEndChange(next);
      onSeek(next);
    }
  };

  return (
    <div className="space-y-2.5 select-none">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 text-xs font-mono text-slate-600 tabular-nums">
          <span>
            Playhead: <strong className="text-slate-900">{formatTimecode(currentTime)}</strong>
          </span>
          <span className="text-slate-300" aria-hidden="true">
            /
          </span>
          <span>Total: {formatTimecode(duration)}</span>
        </div>

        <button
          type="button"
          disabled={disabled || duration <= 0 || safeEnd <= safeStart}
          onClick={onTogglePlaySegment}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          {isPlayingSegment ? (
            <>
              <Pause className="w-3.5 h-3.5 text-blue-600 shrink-0" aria-hidden="true" />
              <span>Pause Segment</span>
            </>
          ) : (
            <>
              <Play className="w-3.5 h-3.5 text-blue-600 shrink-0" aria-hidden="true" />
              <span>Preview Segment</span>
            </>
          )}
        </button>
      </div>

      <div className="pt-4 pb-1 px-2">
        <div
          ref={trackRef}
          onPointerDown={(e) => {
            if (disabled || duration <= 0) return;
            setDragTarget('playhead');
            applyDragAtClientX('playhead', e.clientX);
          }}
          className={`relative h-12 rounded-lg bg-slate-100 border border-slate-200 touch-none ${
            disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
          }`}
        >
          {/* Dimmed out-of-range regions */}
          <div
            className="absolute inset-y-0 left-0 bg-slate-200/75 rounded-l-lg pointer-events-none"
            style={{ width: `${startPercent}%` }}
          />
          <div
            className="absolute inset-y-0 right-0 bg-slate-200/75 rounded-r-lg pointer-events-none"
            style={{ width: `${Math.max(0, 100 - endPercent)}%` }}
          />

          {/* Selected clip range */}
          <div
            className="absolute inset-y-0 bg-blue-600/15 border-y-2 border-blue-600 pointer-events-none"
            style={{
              left: `${startPercent}%`,
              width: `${Math.max(0, endPercent - startPercent)}%`,
            }}
          />

          {/* Playhead line */}
          <div
            className="absolute -top-1.5 -bottom-1.5 w-0.5 bg-slate-900 pointer-events-none z-10"
            style={{ left: `${playheadPercent}%` }}
          >
            <div className="w-2.5 h-2.5 -ml-[4px] -mt-0.5 bg-slate-900 rotate-45 rounded-[1px]" />
          </div>

          {/* Start handle */}
          <div
            role="slider"
            tabIndex={disabled ? -1 : 0}
            aria-label="Trim start time"
            aria-valuemin={0}
            aria-valuemax={roundSeconds(Math.max(0, safeEnd - MIN_CLIP_GAP))}
            aria-valuenow={roundSeconds(safeStart)}
            onPointerDown={(e) => {
              e.stopPropagation();
              if (disabled || duration <= 0) return;
              setDragTarget('start');
            }}
            onKeyDown={(e) => handleMarkerKeyDown('start', e)}
            style={{ left: `${startPercent}%` }}
            className={`group absolute -top-1 -bottom-1 -translate-x-1/2 w-4 flex items-center justify-center rounded bg-blue-600 text-white shadow-sm z-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
              disabled ? 'cursor-not-allowed' : 'cursor-ew-resize hover:bg-blue-700'
            }`}
          >
            <span className="w-0.5 h-4 bg-white/80 rounded-full" />
            <span
              className={`absolute -top-7 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded bg-slate-900 text-white font-mono text-[10px] whitespace-nowrap pointer-events-none transition-opacity ${
                dragTarget === 'start' ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
              }`}
            >
              In {safeStart.toFixed(2)}s
            </span>
          </div>

          {/* End handle */}
          <div
            role="slider"
            tabIndex={disabled ? -1 : 0}
            aria-label="Trim end time"
            aria-valuemin={roundSeconds(Math.min(duration, safeStart + MIN_CLIP_GAP))}
            aria-valuemax={roundSeconds(duration)}
            aria-valuenow={roundSeconds(safeEnd)}
            onPointerDown={(e) => {
              e.stopPropagation();
              if (disabled || duration <= 0) return;
              setDragTarget('end');
            }}
            onKeyDown={(e) => handleMarkerKeyDown('end', e)}
            style={{ left: `${endPercent}%` }}
            className={`group absolute -top-1 -bottom-1 -translate-x-1/2 w-4 flex items-center justify-center rounded bg-blue-600 text-white shadow-sm z-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
              disabled ? 'cursor-not-allowed' : 'cursor-ew-resize hover:bg-blue-700'
            }`}
          >
            <span className="w-0.5 h-4 bg-white/80 rounded-full" />
            <span
              className={`absolute -top-7 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded bg-slate-900 text-white font-mono text-[10px] whitespace-nowrap pointer-events-none transition-opacity ${
                dragTarget === 'end' ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
              }`}
            >
              Out {safeEnd.toFixed(2)}s
            </span>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between px-2 text-[11px] font-mono text-slate-400 tabular-nums">
        {ticks.map((tick) => (
          <span key={tick.ratio}>{tick.label}</span>
        ))}
      </div>
    </div>
  );
});
