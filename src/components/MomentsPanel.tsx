import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Film,
  KeyRound,
  ListPlus,
  Loader2,
  Sparkles,
} from 'lucide-react';
import {
  AUTO_CLIP_DURATION_PRESETS,
  AutoClipDurationPreset,
  isLongDurationPreset,
} from '../types/studio';
import { formatTimecode } from '../utils/time';
import {
  computeAutoClipCount,
  MomentCountOption,
  resolveTargetMomentCount,
  VideoMoment,
} from '../utils/videoAnalysis';

interface MomentsPanelProps {
  hasVideo: boolean;
  duration: number;
  isBusy: boolean;
  analyzingTask: 'moments' | 'auto-clips' | null;
  hasServerKey: boolean;
  apiKey: string;
  focusPrompt: string;
  momentCount: MomentCountOption;
  autoClipDuration: AutoClipDurationPreset;
  moments: VideoMoment[];
  activeMomentIndex: number | null;
  selectedMomentIndices: number[];
  errorMessage: string | null;
  retryStatusMessage?: string | null;
  skipLocalEdges: boolean;
  onApiKeyChange: (next: string) => void;
  onFocusPromptChange: (next: string) => void;
  onMomentCountChange: (next: MomentCountOption) => void;
  onAutoClipDurationChange: (next: AutoClipDurationPreset) => void;
  onToggleSkipLocalEdges: (next: boolean) => void;
  onAnalyze: () => void;
  onAutoGenerateClips: () => void;
  onGenerateLocalClips: () => void;
  onSelectMoment: (moment: VideoMoment, index: number) => void;
  onToggleMomentCheck: (index: number) => void;
  onSelectAllMoments: () => void;
  onClearMomentChecks: () => void;
  onAddCheckedToQueue: () => void;
  onQueueAllMoments: () => void;
  isQueuingAll?: boolean;
  unqueuedMomentsCount?: number;
}

function formatFramingHint(moment: VideoMoment): string | null {
  if (!moment.framingMode) return null;
  if (moment.framingMode === 'letterbox') return 'Fit (Black Bars)';
  if (moment.framingMode === 'blur-fit') return 'Blur-Fit';
  if (moment.framingMode === 'split') return 'Split (2-Person)';
  return `Crop ${Math.round(moment.focusX ?? 50)}%`;
}

export const MomentsPanel = React.memo(function MomentsPanel({
  hasVideo,
  duration,
  isBusy,
  analyzingTask,
  hasServerKey,
  apiKey,
  focusPrompt,
  momentCount,
  autoClipDuration,
  moments,
  activeMomentIndex,
  selectedMomentIndices,
  errorMessage,
  retryStatusMessage,
  skipLocalEdges,
  onApiKeyChange,
  onFocusPromptChange,
  onMomentCountChange,
  onAutoClipDurationChange,
  onToggleSkipLocalEdges,
  onAnalyze,
  onAutoGenerateClips,
  onGenerateLocalClips,
  onSelectMoment,
  onToggleMomentCheck,
  onSelectAllMoments,
  onClearMomentChecks,
  onAddCheckedToQueue,
  onQueueAllMoments,
  isQueuingAll = false,
  unqueuedMomentsCount,
}: MomentsPanelProps) {
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [revealKey, setRevealKey] = useState(false);

  const isAnalyzing = analyzingTask !== null;
  const hasCustomKey = apiKey.trim().length > 0;
  const canAnalyze = hasVideo && duration > 0 && !isBusy && !isAnalyzing && (hasCustomKey || hasServerKey);
  const autoClipCap = computeAutoClipCount(duration, autoClipDuration);
  const isLongPreset = isLongDurationPreset(autoClipDuration);
  const selectedSet = new Set(selectedMomentIndices);

  const keyInputVisible = showKeyInput || !hasServerKey;

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <Sparkles className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900">
              AI Key Moments &amp; Auto-Clips
            </h2>
            <p className="text-xs text-slate-500">
              Main Video only · auto-generate {autoClipDuration}s clips (skipping intros, outros &amp; ads, capped at 20), then merge or batch-queue.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 text-xs shrink-0">
          {hasCustomKey ? (
            <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium whitespace-nowrap">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Custom Gemini key active</span>
            </span>
          ) : hasServerKey ? (
            <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium whitespace-nowrap">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Server Gemini key ready</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-amber-700 font-medium whitespace-nowrap">
              <KeyRound className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Enter Gemini API key</span>
            </span>
          )}

          {hasServerKey && (
            <button
              type="button"
              onClick={() => setShowKeyInput((prev) => !prev)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              {keyInputVisible ? 'Hide Key Input' : 'Use Custom Key'}
            </button>
          )}
        </div>
      </div>

      {keyInputVisible && (
        <div className="pt-4 border-t border-slate-200 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="gemini-api-key" className="text-xs font-semibold text-slate-700">
              Gemini API Key {hasServerKey ? '(optional override)' : ''}
            </label>
            {hasCustomKey && (
              <button
                type="button"
                onClick={() => onApiKeyChange('')}
                className="text-xs font-medium text-slate-500 hover:text-slate-800 transition-colors whitespace-nowrap"
              >
                Clear key
              </button>
            )}
          </div>

          <div className="relative">
            <KeyRound
              className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="gemini-api-key"
              type={revealKey ? 'text' : 'password'}
              value={apiKey}
              disabled={isAnalyzing}
              onChange={(e) => onApiKeyChange(e.target.value)}
              placeholder={
                hasServerKey
                  ? 'Leave blank to use configured server GEMINI_API_KEY'
                  : 'Paste your Gemini API key (AIza...)'
              }
              autoComplete="off"
              className="w-full h-10 pl-10 pr-10 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600 disabled:bg-slate-100"
            />
            <button
              type="button"
              onClick={() => setRevealKey((prev) => !prev)}
              aria-label={revealKey ? 'Hide API key' : 'Show API key'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
            >
              {revealKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
          <p className="text-[11px] text-slate-500">
            Sent only to this app&apos;s server endpoint to analyze the current video; never saved to disk.
          </p>
        </div>
      )}

      <div className="pt-4 border-t border-slate-200 flex flex-col lg:flex-row items-stretch lg:items-center gap-2.5">
        <input
          type="text"
          value={focusPrompt}
          disabled={!hasVideo || isAnalyzing}
          onChange={(e) => onFocusPromptChange(e.target.value)}
          placeholder="Optional focus (e.g., highlight moments, key explanation, product demo)"
          aria-label="Moment detection focus prompt"
          className="flex-1 h-10 px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600 disabled:bg-slate-100 disabled:text-slate-400"
        />

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
          <select
            id="moment-count-select"
            aria-label="Desired moment count"
            value={String(momentCount)}
            disabled={!hasVideo || isAnalyzing}
            onChange={(e) => {
              const val = e.target.value;
              onMomentCountChange(val === 'auto' ? 'auto' : (Number(val) as 5 | 10 | 15));
            }}
            className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600 disabled:bg-slate-100 disabled:text-slate-400 shrink-0"
          >
            <option value="auto">
              Auto ({duration > 0 ? `up to ${resolveTargetMomentCount('auto', duration)}` : 'by length'})
            </option>
            <option value="5">Up to 5 moments</option>
            <option value="10">Up to 10 moments</option>
            <option value="15">Up to 15 moments</option>
          </select>

          <button
            type="button"
            disabled={!canAnalyze}
            onClick={onAnalyze}
            className="inline-flex items-center justify-center gap-2 px-4 h-10 rounded-lg bg-slate-900 text-sm font-semibold text-white hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
          >
            {analyzingTask === 'moments' ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                <span>Finding Moments...</span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Find Key Moments</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={!canAnalyze}
            onClick={onAutoGenerateClips}
            title={
              duration > 0
                ? `Auto-generate up to ${autoClipCap} ~${autoClipDuration}s standalone clips from Main Video, skipping intros, outros, credits & ads`
                : `Auto-generate ~${autoClipDuration}s clips skipping intros/outros/ads`
            }
            className="inline-flex items-center justify-center gap-2 px-4 h-10 rounded-lg border border-blue-600 bg-blue-50/70 text-sm font-semibold text-blue-700 hover:bg-blue-100/70 disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            {analyzingTask === 'auto-clips' ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                <span>Generating Clips...</span>
              </>
            ) : (
              <>
                <Film className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>
                  Auto-Generate ~{autoClipDuration}s{duration > 0 ? ` (≤${autoClipCap})` : ''}
                </span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Auto-Generate Duration Presets (Main Video only) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-slate-700">Auto-Clip Duration:</span>
          <div
            role="group"
            aria-label="Auto-generate clip duration preset"
            className="inline-flex flex-wrap gap-1 p-0.5 rounded-lg bg-slate-100 border border-slate-200"
          >
            {AUTO_CLIP_DURATION_PRESETS.map((preset) => {
              const active = autoClipDuration === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  disabled={isAnalyzing}
                  onClick={() => onAutoClipDurationChange(preset)}
                  className={`h-7 px-2.5 rounded-md font-mono text-xs font-semibold tabular-nums transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                    active
                      ? 'bg-white text-blue-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {preset}s
                </button>
              );
            })}
          </div>
          <span className="text-[11px] text-slate-500">Main Video only · max 20 clips</span>
        </div>
      </div>

      {isLongPreset && (
        <div className="p-3 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-800 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 mt-0.5 text-amber-600 shrink-0" aria-hidden="true" />
          <span>
            <strong>{autoClipDuration}s preset guardrail:</strong> Longer clips use more browser WebAssembly memory and encode time. Batch Export Queue will automatically run <strong>sequentially (1 at a time)</strong> for crash safety.
          </span>
        </div>
      )}

      {isAnalyzing && retryStatusMessage && (
        <div
          className="p-3.5 rounded-lg border border-amber-200 bg-amber-50 text-sm text-amber-800 flex items-center gap-2.5"
          role="status"
          aria-live="polite"
        >
          <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
          <span>{retryStatusMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div className="p-4 rounded-lg border border-red-200 bg-red-50 text-sm text-red-800 space-y-3">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 mt-0.5 text-red-600 shrink-0" aria-hidden="true" />
            <div className="space-y-1 min-w-0">
              <p className="font-medium text-red-900">{errorMessage}</p>
              {hasVideo && duration > 0 && (
                <p className="text-xs text-red-700/90">
                  You can slice this video locally into up to {autoClipCap} even ~{autoClipDuration}s clips and frame or batch-export them right away.
                </p>
              )}
            </div>
          </div>

          {hasVideo && duration > 0 && (
            <div className="pt-2.5 border-t border-red-200/80 flex flex-wrap items-center justify-between gap-3">
              {duration > 120 ? (
                <label className="inline-flex items-center gap-2 text-xs font-medium text-red-900 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={skipLocalEdges}
                    disabled={isBusy || isAnalyzing}
                    onChange={(e) => onToggleSkipLocalEdges(e.target.checked)}
                    className="w-4 h-4 rounded border-red-300 text-slate-900 focus:ring-slate-900"
                  />
                  <span>Trim first &amp; last 8s intro/outro</span>
                </label>
              ) : (
                <span className="text-xs text-red-700/80">
                  Non-overlapping ~{autoClipDuration}s segments · zero API wait
                </span>
              )}

              <button
                type="button"
                disabled={isBusy || isAnalyzing}
                onClick={onGenerateLocalClips}
                className="inline-flex items-center justify-center gap-2 px-4 h-9 rounded-lg bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
              >
                <Film className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Generate ~{autoClipDuration}s Clips Locally</span>
              </button>
            </div>
          )}
        </div>
      )}

      {moments.length > 0 && (
        <div className="pt-4 border-t border-slate-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-500 tabular-nums">
              <span>
                {moments.length} suggested {moments.length === 1 ? 'clip' : 'clips'}
              </span>
              <span aria-hidden="true"> · </span>
              <span>Click card to load trimmer, or check boxes to batch-queue</span>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isBusy}
                onClick={
                  selectedMomentIndices.length === moments.length
                    ? onClearMomentChecks
                    : onSelectAllMoments
                }
                className="h-8 px-2.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0 tabular-nums"
              >
                {selectedMomentIndices.length === moments.length
                  ? 'Clear Checks'
                  : `Select All (${moments.length})`}
              </button>

              <button
                type="button"
                disabled={isBusy || selectedMomentIndices.length === 0}
                onClick={onAddCheckedToQueue}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 tabular-nums"
              >
                <ListPlus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Add to Export Queue ({selectedMomentIndices.length})</span>
              </button>

              <button
                type="button"
                disabled={isBusy || isQueuingAll || unqueuedMomentsCount === 0}
                onClick={onQueueAllMoments}
                className="inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-lg bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 tabular-nums"
              >
                {isQueuingAll ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                ) : (
                  <ListPlus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>
                  {isQueuingAll
                    ? 'Queuing...'
                    : unqueuedMomentsCount === 0
                      ? `All Queued (${moments.length})`
                      : `Queue All (${unqueuedMomentsCount ?? moments.length})`}
                </span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {moments.map((moment, idx) => {
              const isSelected = activeMomentIndex === idx;
              const isChecked = selectedSet.has(idx);
              const span = Math.max(0, moment.endSec - moment.startSec);
              const hint = formatFramingHint(moment);

              return (
                <div
                  key={`${moment.title}-${moment.startSec}-${idx}`}
                  className={`rounded-lg border transition-colors flex flex-col justify-between ${
                    isSelected
                      ? 'border-blue-600 bg-blue-50/60'
                      : isChecked
                        ? 'border-slate-400 bg-slate-50'
                        : 'border-slate-200 bg-slate-50/50 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <div className="px-4 pt-3.5 pb-1 flex items-start justify-between gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onSelectMoment(moment, idx)}
                      className="text-left text-sm font-semibold text-slate-900 leading-snug hover:text-blue-700 disabled:opacity-50 flex-1"
                    >
                      {moment.title}
                    </button>

                    <label
                      className="flex items-center justify-center p-1 -mr-1 -mt-0.5 cursor-pointer shrink-0"
                      title="Include in batch export selection"
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={isBusy}
                        onChange={() => onToggleMomentCheck(idx)}
                        aria-label={`Select ${moment.title} for batch export`}
                        className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                      />
                    </label>
                  </div>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onSelectMoment(moment, idx)}
                    className="text-left px-4 pb-3.5 pt-1 flex-1 flex flex-col justify-between gap-2.5 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded-b-lg"
                  >
                    <div className="space-y-1.5">
                      <div className="text-xs font-mono text-blue-700 tabular-nums">
                        {formatTimecode(moment.startSec)} – {formatTimecode(moment.endSec)} ·{' '}
                        {span.toFixed(1)}s{hint ? ` · ${hint}` : ''}
                      </div>
                      <p className="text-xs text-slate-600 leading-relaxed">{moment.reason}</p>
                    </div>

                    <div className="text-[11px] font-medium text-slate-500">
                      {isSelected ? (
                        <span className="text-blue-700">Loaded in trim controls</span>
                      ) : (
                        <span>Click to load range</span>
                      )}
                    </div>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
});
