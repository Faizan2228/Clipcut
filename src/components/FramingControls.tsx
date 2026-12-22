import React from 'react';
import {
  ASPECT_RATIO_OPTIONS,
  AspectRatioOption,
  CueTransitionMode,
  ExportResolution,
  getTargetDimensions,
  SafeZonePlatform,
} from '../utils/exportPresets';
import type { SourceCropBounds } from '../utils/letterboxDetect';

interface FramingControlsProps {
  aspectRatio: AspectRatioOption;
  resolution: ExportResolution;
  segmentCount: number;
  cueTransitionMode: CueTransitionMode;
  safeZoneOverlay: SafeZonePlatform;
  stripSourceBars: boolean;
  isDetectingBars?: boolean;
  sourceCropRect?: SourceCropBounds | null;
  hasVideo: boolean;
  disabled?: boolean;
  onAspectRatioChange: (next: AspectRatioOption) => void;
  onCueTransitionModeChange: (next: CueTransitionMode) => void;
  onSafeZoneOverlayChange: (next: SafeZonePlatform) => void;
  onToggleStripSourceBars: (enabled: boolean) => void;
}

const SAFE_ZONE_OPTIONS: { value: SafeZonePlatform; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'shorts', label: 'Shorts' },
  { value: 'reels', label: 'Reels' },
  { value: 'tiktok', label: 'TikTok' },
];

export const FramingControls = React.memo(function FramingControls({
  aspectRatio,
  resolution,
  segmentCount,
  cueTransitionMode,
  safeZoneOverlay,
  stripSourceBars,
  isDetectingBars = false,
  sourceCropRect = null,
  hasVideo,
  disabled = false,
  onAspectRatioChange,
  onCueTransitionModeChange,
  onSafeZoneOverlayChange,
  onToggleStripSourceBars,
}: FramingControlsProps) {
  const isCroppingRatio = aspectRatio !== 'original';
  const targetDims = getTargetDimensions(aspectRatio, resolution);

  return (
    <div className="pt-5 border-t border-slate-200 space-y-4">
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold text-slate-900">
            Aspect Ratio &amp; Social Framing
          </span>
          {targetDims && (
            <span className="text-xs font-mono text-slate-500 tabular-nums">
              Output canvas: {targetDims.width}×{targetDims.height}
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {ASPECT_RATIO_OPTIONS.map((opt) => {
            const isSelected = aspectRatio === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                disabled={disabled}
                onClick={() => onAspectRatioChange(opt.value)}
                className={`h-10 px-3 rounded-lg border text-xs font-semibold transition-colors flex items-center justify-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                  isSelected
                    ? 'border-blue-600 bg-blue-50/70 text-blue-700'
                    : 'border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-block border-[1.5px] rounded-[2px] shrink-0 ${
                    isSelected ? 'border-blue-600' : 'border-slate-500'
                  } ${
                    opt.value === '9:16'
                      ? 'w-2.5 h-4'
                      : opt.value === '4:5'
                        ? 'w-3 h-3.5'
                        : opt.value === '1:1'
                          ? 'w-3.5 h-3.5'
                          : 'w-4 h-2.5'
                  }`}
                />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-1">
        {/* Safe-zone preview overlay toggle */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-700">
              Safe-Zone Preview Overlay
            </span>
            <span className="text-[11px] text-slate-500">Preview only · never exported</span>
          </div>

          <div
            role="group"
            aria-label="Safe-zone preview overlay"
            className="grid grid-cols-4 gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200"
          >
            {SAFE_ZONE_OPTIONS.map((opt) => {
              const isActive = safeZoneOverlay === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={disabled || !isCroppingRatio}
                  onClick={() => onSafeZoneOverlayChange(opt.value)}
                  className={`h-8 px-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed ${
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
        </div>

        {/* Auto-strip baked-in letterbox toggle */}
        <div className="space-y-1.5">
          <span className="block text-xs font-semibold text-slate-700">
            Baked-In Letterbox Cleanup
          </span>
          <label className="flex items-center justify-between gap-3 h-10 px-3 rounded-lg border border-slate-200 bg-slate-50/70 cursor-pointer">
            <div className="flex items-center gap-2.5 min-w-0">
              <input
                type="checkbox"
                checked={stripSourceBars}
                disabled={disabled || !hasVideo || isDetectingBars}
                onChange={(e) => onToggleStripSourceBars(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
              />
              <span className="text-xs font-medium text-slate-800 truncate">
                Auto-strip source black bars
              </span>
            </div>
            <span className="text-[11px] font-mono text-slate-500 tabular-nums whitespace-nowrap shrink-0">
              {isDetectingBars
                ? 'Scanning...'
                : stripSourceBars && sourceCropRect
                  ? `${sourceCropRect.width}×${sourceCropRect.height} active`
                  : stripSourceBars
                    ? 'No bars detected'
                    : 'Off'}
            </span>
          </label>
        </div>
      </div>

      {isCroppingRatio && segmentCount > 1 && (
        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-slate-500">
            Cut Transition ({segmentCount} segments active)
          </span>
          <div
            role="group"
            aria-label="Cut transition mode"
            className="grid grid-cols-3 gap-0.5 p-0.5 rounded-lg bg-slate-100 border border-slate-200"
          >
            <button
              type="button"
              disabled={disabled}
              onClick={() => onCueTransitionModeChange('step')}
              className={`h-8 px-2.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                cueTransitionMode === 'step'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Snap
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onCueTransitionModeChange('smooth')}
              className={`h-8 px-2.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                cueTransitionMode === 'smooth'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Linear Pan
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onCueTransitionModeChange('ease-in-out')}
              className={`h-8 px-2.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                cueTransitionMode === 'ease-in-out'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Eased Pan
            </button>
          </div>
        </div>
      )}
    </div>
  );
});
