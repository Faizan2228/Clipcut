import React from 'react';
import { Loader2, Plus, ScanFace, Sparkles, Undo2, X } from 'lucide-react';
import {
  AspectRatioOption,
  BEST_FRAMING_PRESETS,
  BestFramingPreset,
  CueTransitionMode,
  DEFAULT_SPEAKER_HOLD_SEC,
  FramingMode,
  FramingSegment,
  LowConfidenceFallback,
} from '../utils/exportPresets';

interface FramingSegmentsBarProps {
  segments: FramingSegment[];
  selectedSegmentId: string | null;
  activeSegmentId: string | null;
  aspectRatio: AspectRatioOption;
  cueTransitionMode?: CueTransitionMode;
  speakerHoldSec?: number;
  lowConfidenceFallback?: LowConfidenceFallback;
  currentTime: number;
  trimStart: number;
  trimEnd: number;
  disabled?: boolean;
  isAutoReframing?: boolean;
  autoReframeProgress?: number;
  autoReframeStatus?: string | null;
  canUndoAutoReframe?: boolean;
  onAutoReframe?: () => void;
  onCancelAutoReframe?: () => void;
  onUndoAutoReframe?: () => void;
  onApplyBestPreset?: (preset: BestFramingPreset) => void;
  onCueTransitionModeChange?: (mode: CueTransitionMode) => void;
  onSpeakerHoldSecChange?: (sec: number) => void;
  onLowConfidenceFallbackChange?: (mode: LowConfidenceFallback) => void;
  onSelectSegment: (segment: FramingSegment) => void;
  onSplitAtPlayhead: () => void;
  onDeleteSegment: (segmentId: string) => void;
  onResetSegments: () => void;
  onUpdateSegmentFocusX: (segmentId: string, focusX: number) => void;
  onUpdateSegmentSplitFocusX: (
    segmentId: string,
    half: 'top' | 'bottom',
    focusX: number
  ) => void;
  onUpdateSegmentSplitZoom?: (
    segmentId: string,
    half: 'top' | 'bottom',
    zoom: number
  ) => void;
  onUpdateSegmentSplitOffsetY?: (
    segmentId: string,
    half: 'top' | 'bottom',
    offsetY: number
  ) => void;
  onUpdateSegmentOffsetY?: (segmentId: string, offsetY: number) => void;
  onUpdateSegmentEditorial?: (
    segmentId: string,
    patch: Partial<
      Pick<
        FramingSegment,
        'zoom' | 'punchInZoom' | 'splitDivider' | 'splitGapPx' | 'cinemaVignette'
      >
    >
  ) => void;
  onUpdateSegmentMode: (segmentId: string, mode: FramingMode) => void;
}

const PAN_PRESETS = [
  { label: 'Left', value: 0 },
  { label: 'Center', value: 50 },
  { label: 'Right', value: 100 },
] as const;

const MODE_OPTIONS: { value: FramingMode; label: string; title: string }[] = [
  { value: 'crop', label: 'Smart Focus', title: 'Crop with eased speaker tracking & headroom guard' },
  { value: 'split', label: 'Editorial Split', title: 'Podcast 2-person split with divider & dual zoom' },
  { value: 'blur-fit', label: 'Cinema Blur-Fit', title: 'Full frame over soft blurred backdrop with vignette' },
  { value: 'letterbox', label: 'Fit (Black Bars)', title: 'Full frame inside black bars — zero crop' },
];

const EASING_OPTIONS: { value: CueTransitionMode; label: string }[] = [
  { value: 'step', label: 'Cut' },
  { value: 'smooth', label: 'Linear Pan' },
  { value: 'ease-in-out', label: 'Eased Pan' },
];

function formatSecShort(sec: number): string {
  const rounded = Math.round(sec * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function summarizeSegmentMode(seg: FramingSegment): string {
  const y = Math.round(seg.offsetY ?? 0);
  const yTag = y !== 0 ? ` Y${y > 0 ? `+${y}` : y}%` : '';
  const confTag = seg.confidence !== undefined ? ` · ${Math.round(seg.confidence * 100)}%` : '';
  const cutTag = seg.isSceneCut ? ' · Cut' : '';
  if (seg.mode === 'letterbox') return `Fit${yTag}${cutTag}`;
  if (seg.mode === 'blur-fit') return `Cinema Blur${seg.cinemaVignette ? ' (V)' : ''}${yTag}${cutTag}`;
  if (seg.mode === 'split') {
    return `Split ${Math.round(seg.topFocusX ?? 25)}/${Math.round(seg.bottomFocusX ?? 75)}%${cutTag}`;
  }
  return `Crop ${Math.round(seg.focusX)}%${seg.punchInZoom ? ' ⚡' : ''}${confTag}${cutTag}`;
}

function segmentBarColor(mode: FramingMode, isSelected: boolean): string {
  if (mode === 'split') return isSelected ? 'bg-indigo-600' : 'bg-indigo-400/80';
  if (mode === 'blur-fit') return isSelected ? 'bg-sky-600' : 'bg-sky-400/80';
  if (mode === 'letterbox') return isSelected ? 'bg-slate-700' : 'bg-slate-400/80';
  return isSelected ? 'bg-blue-600' : 'bg-blue-400/80';
}

export const FramingSegmentsBar = React.memo(function FramingSegmentsBar({
  segments,
  selectedSegmentId,
  activeSegmentId,
  aspectRatio,
  cueTransitionMode = 'step',
  speakerHoldSec = DEFAULT_SPEAKER_HOLD_SEC,
  lowConfidenceFallback = 'hold',
  currentTime,
  trimStart,
  trimEnd,
  disabled = false,
  isAutoReframing = false,
  autoReframeProgress = 0,
  autoReframeStatus = null,
  canUndoAutoReframe = false,
  onAutoReframe,
  onCancelAutoReframe,
  onUndoAutoReframe,
  onApplyBestPreset,
  onCueTransitionModeChange,
  onSpeakerHoldSecChange,
  onLowConfidenceFallbackChange,
  onSelectSegment,
  onSplitAtPlayhead,
  onDeleteSegment,
  onResetSegments,
  onUpdateSegmentFocusX,
  onUpdateSegmentSplitFocusX,
  onUpdateSegmentSplitZoom,
  onUpdateSegmentSplitOffsetY,
  onUpdateSegmentOffsetY,
  onUpdateSegmentEditorial,
  onUpdateSegmentMode,
}: FramingSegmentsBarProps) {
  const sorted = [...segments].sort((a, b) => a.startSec - b.startSec);
  const editingSegment =
    sorted.find((s) => s.id === selectedSegmentId) ??
    sorted.find((s) => s.id === activeSegmentId) ??
    sorted[0] ??
    null;

  const editingIndex = editingSegment
    ? sorted.findIndex((s) => s.id === editingSegment.id)
    : -1;

  const trimSpan = Math.max(0.5, trimEnd - trimStart);
  const playheadPct = Math.min(100, Math.max(0, ((currentTime - trimStart) / trimSpan) * 100));

  const canSplitAtPlayhead =
    !disabled &&
    trimEnd > trimStart &&
    currentTime > trimStart + 0.3 &&
    currentTime < trimEnd - 0.3 &&
    sorted.some((s) => currentTime > s.startSec + 0.3 && currentTime < s.endSec - 0.3);

  const topVal = Math.round(editingSegment?.topFocusX ?? 25);
  const bottomVal = Math.round(editingSegment?.bottomFocusX ?? 75);
  const topZoomVal = editingSegment?.topZoom ?? 1;
  const bottomZoomVal = editingSegment?.bottomZoom ?? 1;
  const topYVal = Math.round(editingSegment?.topOffsetY ?? 0);
  const bottomYVal = Math.round(editingSegment?.bottomOffsetY ?? 0);
  const splitGapVal = editingSegment?.splitGapPx ?? 4;
  const splitDividerVal = editingSegment?.splitDivider ?? true;
  const cropZoomVal = editingSegment?.zoom ?? 1;

  return (
    <div className="pt-4 border-t border-slate-200 space-y-3">
      {/* One-Click "Best Framing" Presets */}
      {onApplyBestPreset && (
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
            <Sparkles className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
            <span>Best Framing Presets</span>
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {BEST_FRAMING_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                title={preset.description}
                onClick={() => onApplyBestPreset(preset)}
                className="h-7 px-2.5 rounded-md border border-slate-300 bg-white text-[11px] font-semibold text-slate-800 hover:border-blue-500 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-45 transition-colors whitespace-nowrap"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-500 tabular-nums">
          <span className="font-semibold text-slate-900">Per-Cut Framing</span>
          <span aria-hidden="true"> · </span>
          <span>
            {sorted.length} {sorted.length === 1 ? 'cut' : 'cuts'}
          </span>
          <span aria-hidden="true"> · </span>
          <span>
            {aspectRatio === 'original'
              ? 'Select 9:16, 4:5, or 1:1 below to apply portrait framing'
              : editingSegment?.mode === 'split'
                ? 'Drag either pane on preview to adjust X & Y'
                : 'Drag crop box on preview for X & headroom Y'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onAutoReframe &&
            (isAutoReframing ? (
              <button
                type="button"
                onClick={onCancelAutoReframe}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-red-300 bg-white text-xs font-medium text-red-700 hover:bg-red-50 transition-colors whitespace-nowrap shrink-0 tabular-nums"
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                <span>Tracking {Math.round(autoReframeProgress)}% · Cancel</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={disabled || trimEnd <= trimStart}
                onClick={onAutoReframe}
                title="Analyze frames locally to track the active speaker across 9:16 cuts with headroom & seam guard"
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-blue-600 bg-blue-50 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
              >
                <ScanFace className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Auto Reframe</span>
              </button>
            ))}

          {canUndoAutoReframe && onUndoAutoReframe && !isAutoReframing && (
            <button
              type="button"
              disabled={disabled}
              onClick={onUndoAutoReframe}
              title="Restore previous manual cuts"
              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
            >
              <Undo2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Undo</span>
            </button>
          )}

          <button
            type="button"
            disabled={!canSplitAtPlayhead}
            onClick={onSplitAtPlayhead}
            title={
              canSplitAtPlayhead
                ? 'Split the active segment at the current playhead timestamp'
                : 'Move playhead at least 0.3s inside a segment to split it'
            }
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-slate-900 text-xs font-medium text-white hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 tabular-nums"
          >
            <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Split Cut ({currentTime.toFixed(1)}s)</span>
          </button>

          {sorted.length > 1 && (
            <button
              type="button"
              disabled={disabled}
              onClick={onResetSegments}
              className="h-8 px-2.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
            >
              Reset Cuts
            </button>
          )}
        </div>
      </div>

      {autoReframeStatus && (
        <div className="text-[11px] text-blue-700 bg-blue-50/70 border border-blue-200 rounded-md px-2.5 py-1.5">
          {autoReframeStatus}
        </div>
      )}

      {/* Visual Keyframe Timeline Strip with clickable markers */}
      {sorted.length > 0 && (
        <div className="space-y-1">
          <div className="relative h-7 w-full rounded-md bg-slate-100 border border-slate-200 overflow-hidden flex">
            {sorted.map((seg, idx) => {
              const isSelected = editingSegment?.id === seg.id;
              const segWidthPct = Math.max(2, ((seg.endSec - seg.startSec) / trimSpan) * 100);
              const leftPct = Math.max(0, ((seg.startSec - trimStart) / trimSpan) * 100);
              const lowConf = seg.confidence !== undefined && seg.confidence < 0.65;
              return (
                <button
                  key={`kf-${seg.id}`}
                  type="button"
                  disabled={disabled}
                  onClick={() => onSelectSegment(seg)}
                  title={`Cut ${idx + 1}: ${formatSecShort(seg.startSec)}–${formatSecShort(seg.endSec)}s · ${summarizeSegmentMode(seg)}`}
                  className={`absolute inset-y-0 border-r border-white/70 text-[10px] font-mono text-white font-semibold flex items-center justify-center px-1 truncate transition-opacity ${segmentBarColor(seg.mode, isSelected)} ${
                    isSelected ? 'ring-2 ring-inset ring-white z-10' : 'opacity-85 hover:opacity-100'
                  }`}
                  style={{ left: `${leftPct}%`, width: `${Math.min(100 - leftPct, segWidthPct)}%` }}
                >
                  <span className="truncate">
                    #{idx + 1}
                    {seg.confidence !== undefined ? ` ${Math.round(seg.confidence * 100)}%` : ''}
                  </span>
                  {lowConf && (
                    <span
                      className="ml-1 w-1.5 h-1.5 rounded-full bg-amber-300 shrink-0"
                      title="Low speaker confidence — inspect cut"
                    />
                  )}
                </button>
              );
            })}
            {/* Live Playhead Indicator */}
            <div
              aria-hidden="true"
              className="absolute inset-y-0 w-0.5 bg-red-500 z-20 pointer-events-none"
              style={{ left: `${playheadPct}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 tabular-nums">
            <span>{formatSecShort(trimStart)}s</span>
            <span>Click any keyframe marker to jump &amp; fix</span>
            <span>{formatSecShort(trimEnd)}s</span>
          </div>
        </div>
      )}

      {/* Keyframe Cut Chips */}
      {sorted.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {sorted.map((seg, idx) => {
            const isSelected = editingSegment?.id === seg.id;
            const isAtPlayhead = activeSegmentId === seg.id;
            return (
              <div
                key={seg.id}
                className={`inline-flex items-stretch rounded-lg border overflow-hidden transition-colors ${
                  isSelected
                    ? 'border-blue-600 bg-blue-50/80 text-blue-900'
                    : isAtPlayhead
                      ? 'border-blue-400 bg-blue-50/40 text-slate-900'
                      : 'border-slate-300 bg-slate-50 text-slate-700'
                }`}
              >
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onSelectSegment(seg)}
                  title={`Jump to Cut ${idx + 1} (${formatSecShort(seg.startSec)}s)`}
                  className="px-2.5 py-1 text-[11px] font-mono font-medium tabular-nums hover:bg-white/60 disabled:opacity-50 whitespace-nowrap"
                >
                  Cut {idx + 1}: {formatSecShort(seg.startSec)}–{formatSecShort(seg.endSec)}s ·{' '}
                  {summarizeSegmentMode(seg)}
                </button>

                {sorted.length > 1 && (
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={`Remove Cut ${idx + 1}`}
                    title={`Merge Cut ${idx + 1} with adjacent cut`}
                    onClick={() => onDeleteSegment(seg.id)}
                    className="px-1.5 border-l border-current/15 text-slate-400 hover:text-red-600 hover:bg-white/70 disabled:opacity-50 flex items-center justify-center"
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {editingSegment && (
        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <span className="text-xs font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
              Cut {editingIndex + 1} ({formatSecShort(editingSegment.startSec)}–
              {formatSecShort(editingSegment.endSec)}s)
              {editingSegment.confidence !== undefined && (
                <span className="ml-2 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px]">
                  Speaker {Math.round(editingSegment.confidence * 100)}%
                </span>
              )}
            </span>

            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Selected cut framing mode"
                className="grid grid-cols-2 sm:grid-cols-4 gap-0.5 p-0.5 rounded-lg bg-slate-200/80 border border-slate-200"
              >
                {MODE_OPTIONS.map((opt) => {
                  const isActive = editingSegment.mode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={disabled}
                      title={opt.title}
                      onClick={() => onUpdateSegmentMode(editingSegment.id, opt.value)}
                      className={`h-7 px-2 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                        isActive
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              {onCueTransitionModeChange && (
                <select
                  aria-label="Reframe pan easing"
                  value={cueTransitionMode}
                  disabled={disabled}
                  onChange={(e) => onCueTransitionModeChange(e.target.value as CueTransitionMode)}
                  className="h-7 px-2 rounded-md border border-slate-300 bg-white text-[11px] font-medium text-slate-700"
                >
                  {EASING_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              )}

              {onSpeakerHoldSecChange && (
                <label
                  className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-slate-300 bg-white text-[11px] font-medium text-slate-700 whitespace-nowrap"
                  title="Minimum hold time before switching to another speaker (0.6s–4.0s)"
                >
                  <span className="text-slate-500">Hold</span>
                  <select
                    aria-label="Speaker switch hold time"
                    value={String(speakerHoldSec)}
                    disabled={disabled}
                    onChange={(e) => onSpeakerHoldSecChange(Number(e.target.value))}
                    className="bg-transparent text-[11px] font-mono font-semibold text-slate-900 focus:outline-none tabular-nums"
                  >
                    {[0.6, 1.0, 1.4, 1.8, 2.4, 3.0, 4.0].map((val) => (
                      <option key={val} value={String(val)}>
                        {val.toFixed(1)}s
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {onLowConfidenceFallbackChange && (
                <select
                  aria-label="Fallback when face confidence drops"
                  title="Choose what Smart Focus does when a face is temporarily lost"
                  value={lowConfidenceFallback}
                  disabled={disabled}
                  onChange={(e) =>
                    onLowConfidenceFallbackChange(e.target.value as LowConfidenceFallback)
                  }
                  className="h-7 px-2 rounded-md border border-slate-300 bg-white text-[11px] font-medium text-slate-700"
                >
                  <option value="hold">Lost Face: Hold</option>
                  <option value="blur-fit">Lost Face: Blur-Fit</option>
                </select>
              )}
            </div>
          </div>

          {editingSegment.mode === 'crop' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5">
                <div className="flex items-center gap-1 shrink-0">
                  {PAN_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      disabled={disabled}
                      onClick={() => onUpdateSegmentFocusX(editingSegment.id, preset.value)}
                      className={`h-7 px-2.5 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                        Math.round(editingSegment.focusX) === preset.value
                          ? 'border-blue-600 bg-blue-50 text-blue-700'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(editingSegment.focusX)}
                  disabled={disabled}
                  onChange={(e) =>
                    onUpdateSegmentFocusX(editingSegment.id, Number(e.target.value))
                  }
                  aria-label={`Focus X percentage for Cut ${editingIndex + 1}`}
                  className="flex-1 min-w-[120px] accent-blue-600 cursor-pointer disabled:opacity-50"
                />

                <span className="text-xs font-mono font-semibold text-slate-900 tabular-nums w-10 text-right shrink-0">
                  {Math.round(editingSegment.focusX)}%
                </span>
              </div>

              {onUpdateSegmentEditorial && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={Boolean(editingSegment.punchInZoom)}
                      disabled={disabled}
                      onChange={(e) =>
                        onUpdateSegmentEditorial(editingSegment.id, {
                          punchInZoom: e.target.checked,
                        })
                      }
                      className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                    />
                    <span>Punch-In Zoom (1.0× → 1.08× hook emphasis)</span>
                  </label>

                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-medium text-slate-600">Zoom</span>
                    <input
                      type="range"
                      min={1}
                      max={1.35}
                      step={0.01}
                      value={cropZoomVal}
                      disabled={disabled}
                      onChange={(e) =>
                        onUpdateSegmentEditorial(editingSegment.id, {
                          zoom: Number(e.target.value),
                        })
                      }
                      className="w-24 accent-blue-600 cursor-pointer"
                    />
                    <span className="text-[11px] font-mono text-slate-800 w-10 text-right tabular-nums">
                      {cropZoomVal.toFixed(2)}×
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {editingSegment.mode === 'split' && (
            <div className="space-y-2.5 pt-1">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-2 bg-white border border-slate-200 rounded-md p-2.5">
                  <div className="text-[11px] font-semibold text-slate-800">Top Speaker Pane</div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-slate-500 w-10 shrink-0">Focus X</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={topVal}
                      disabled={disabled}
                      onChange={(e) =>
                        onUpdateSegmentSplitFocusX(editingSegment.id, 'top', Number(e.target.value))
                      }
                      className="flex-1 accent-blue-600 cursor-pointer"
                    />
                    <span className="text-[11px] font-mono font-semibold text-slate-900 w-9 text-right tabular-nums">
                      {topVal}%
                    </span>
                  </div>
                  {onUpdateSegmentSplitZoom && (
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-slate-500 w-10 shrink-0">Zoom</span>
                      <input
                        type="range"
                        min={1}
                        max={1.35}
                        step={0.01}
                        value={topZoomVal}
                        disabled={disabled}
                        onChange={(e) =>
                          onUpdateSegmentSplitZoom(editingSegment.id, 'top', Number(e.target.value))
                        }
                        className="flex-1 accent-blue-600 cursor-pointer"
                      />
                      <span className="text-[11px] font-mono text-slate-700 w-9 text-right tabular-nums">
                        {topZoomVal.toFixed(2)}×
                      </span>
                    </div>
                  )}
                  {onUpdateSegmentSplitOffsetY && (
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-slate-500 w-10 shrink-0">Pos Y</span>
                      <input
                        type="range"
                        min={-100}
                        max={100}
                        step={2}
                        value={topYVal}
                        disabled={disabled}
                        onChange={(e) =>
                          onUpdateSegmentSplitOffsetY(editingSegment.id, 'top', Number(e.target.value))
                        }
                        className="flex-1 accent-blue-600 cursor-pointer"
                      />
                      <span className="text-[11px] font-mono text-slate-700 w-9 text-right tabular-nums">
                        {topYVal > 0 ? `+${topYVal}` : topYVal}
                      </span>
                    </div>
                  )}
                </div>

                <div className="space-y-2 bg-white border border-slate-200 rounded-md p-2.5">
                  <div className="text-[11px] font-semibold text-slate-800">Bottom Speaker Pane</div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-slate-500 w-10 shrink-0">Focus X</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={bottomVal}
                      disabled={disabled}
                      onChange={(e) =>
                        onUpdateSegmentSplitFocusX(editingSegment.id, 'bottom', Number(e.target.value))
                      }
                      className="flex-1 accent-blue-600 cursor-pointer"
                    />
                    <span className="text-[11px] font-mono font-semibold text-slate-900 w-9 text-right tabular-nums">
                      {bottomVal}%
                    </span>
                  </div>
                  {onUpdateSegmentSplitZoom && (
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-slate-500 w-10 shrink-0">Zoom</span>
                      <input
                        type="range"
                        min={1}
                        max={1.35}
                        step={0.01}
                        value={bottomZoomVal}
                        disabled={disabled}
                        onChange={(e) =>
                          onUpdateSegmentSplitZoom(editingSegment.id, 'bottom', Number(e.target.value))
                        }
                        className="flex-1 accent-blue-600 cursor-pointer"
                      />
                      <span className="text-[11px] font-mono text-slate-700 w-9 text-right tabular-nums">
                        {bottomZoomVal.toFixed(2)}×
                      </span>
                    </div>
                  )}
                  {onUpdateSegmentSplitOffsetY && (
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-slate-500 w-10 shrink-0">Pos Y</span>
                      <input
                        type="range"
                        min={-100}
                        max={100}
                        step={2}
                        value={bottomYVal}
                        disabled={disabled}
                        onChange={(e) =>
                          onUpdateSegmentSplitOffsetY(editingSegment.id, 'bottom', Number(e.target.value))
                        }
                        className="flex-1 accent-blue-600 cursor-pointer"
                      />
                      <span className="text-[11px] font-mono text-slate-700 w-9 text-right tabular-nums">
                        {bottomYVal > 0 ? `+${bottomYVal}` : bottomYVal}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {onUpdateSegmentEditorial && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={splitDividerVal}
                      disabled={disabled}
                      onChange={(e) =>
                        onUpdateSegmentEditorial(editingSegment.id, {
                          splitDivider: e.target.checked,
                        })
                      }
                      className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                    />
                    <span>Show clean divider line &amp; shadow</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-medium text-slate-600">Gap</span>
                    <input
                      type="range"
                      min={0}
                      max={12}
                      step={1}
                      value={splitGapVal}
                      disabled={disabled || !splitDividerVal}
                      onChange={(e) =>
                        onUpdateSegmentEditorial(editingSegment.id, {
                          splitGapPx: Number(e.target.value),
                        })
                      }
                      className="w-24 accent-blue-600 cursor-pointer disabled:opacity-45"
                    />
                    <span className="text-[11px] font-mono text-slate-700 w-9 text-right tabular-nums">
                      {splitGapVal}px
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {(editingSegment.mode === 'blur-fit' || editingSegment.mode === 'letterbox') && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-600">
                  Full source frame inside {aspectRatio === 'original' ? 'output' : aspectRatio}{' '}
                  canvas with{' '}
                  {editingSegment.mode === 'blur-fit'
                    ? 'a softened backdrop and optional vignette'
                    : 'solid black bars—no horizontal cropping'}
                  .
                </p>
                {editingSegment.mode === 'blur-fit' && onUpdateSegmentEditorial && (
                  <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={Boolean(editingSegment.cinemaVignette)}
                      disabled={disabled}
                      onChange={(e) =>
                        onUpdateSegmentEditorial(editingSegment.id, {
                          cinemaVignette: e.target.checked,
                        })
                      }
                      className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                    />
                    <span>Cinema Vignette</span>
                  </label>
                )}
              </div>
              {onUpdateSegmentOffsetY && aspectRatio !== 'original' && (
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <span className="text-xs font-medium text-slate-700 whitespace-nowrap shrink-0">
                    Vertical Position
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {[
                      { label: 'Up', val: Math.max(-100, Math.round((editingSegment.offsetY ?? 0) - 15)) },
                      { label: 'Top', val: -100 },
                      { label: 'Center', val: 0 },
                      { label: 'Bottom', val: 100 },
                      { label: 'Down', val: Math.min(100, Math.round((editingSegment.offsetY ?? 0) + 15)) },
                    ].map((btn) => {
                      const currentY = Math.round(editingSegment.offsetY ?? 0);
                      const isActivePreset =
                        (btn.label === 'Top' || btn.label === 'Center' || btn.label === 'Bottom') &&
                        currentY === btn.val;
                      return (
                        <button
                          key={btn.label}
                          type="button"
                          disabled={disabled}
                          onClick={() => onUpdateSegmentOffsetY(editingSegment.id, btn.val)}
                          className={`h-7 px-2 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                            isActivePreset
                              ? 'border-blue-600 bg-blue-50 text-blue-700'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {btn.label}
                        </button>
                      );
                    })}
                  </div>
                  <input
                    type="range"
                    min={-100}
                    max={100}
                    step={2}
                    value={Math.round(editingSegment.offsetY ?? 0)}
                    disabled={disabled}
                    onChange={(e) =>
                      onUpdateSegmentOffsetY(editingSegment.id, Number(e.target.value))
                    }
                    aria-label={`Vertical frame position for Cut ${editingIndex + 1}`}
                    className="flex-1 min-w-[110px] accent-blue-600 cursor-pointer disabled:opacity-50"
                  />
                  <span className="text-xs font-mono font-semibold text-slate-900 tabular-nums w-12 text-right shrink-0">
                    {Math.round(editingSegment.offsetY ?? 0) > 0
                      ? `+${Math.round(editingSegment.offsetY ?? 0)}`
                      : Math.round(editingSegment.offsetY ?? 0)}
                    %
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
