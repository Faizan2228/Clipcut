import React, { useState } from 'react';
import { ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react';
import {
  EXPORT_PRESETS,
  ExportFormat,
  ExportQuality,
  ExportResolution,
  ExportSettings,
  findMatchingPresetId,
  FORMAT_OPTIONS,
  QUALITY_OPTIONS,
  RESOLUTION_OPTIONS,
} from '../utils/exportPresets';

import type { PrivacyMode } from '../types/manifest';

interface ExportSettingsPanelProps {
  settings: ExportSettings;
  disabled?: boolean;
  privacyMode?: PrivacyMode;
  onChange: (next: ExportSettings) => void;
}

export const ExportSettingsPanel = React.memo(function ExportSettingsPanel({
  settings,
  disabled = false,
  privacyMode,
  onChange,
}: ExportSettingsPanelProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const activePresetId = findMatchingPresetId(settings);
  const activePreset = EXPORT_PRESETS.find((p) => p.id === activePresetId);

  const updateField = <K extends keyof ExportSettings>(key: K, value: ExportSettings[K]) => {
    onChange({
      ...settings,
      [key]: value,
    });
  };

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <SlidersHorizontal className="w-4 h-4 text-slate-600 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900">Export Settings &amp; Presets</h2>
            <p className="text-xs text-slate-500 truncate">
              {activePreset ? activePreset.label : 'Custom'} ·{' '}
              {settings.aspectRatio === 'original' ? 'Original ratio' : settings.aspectRatio} ·{' '}
              {settings.resolution === 'original' ? 'Original resolution' : settings.resolution} ·{' '}
              <span className="capitalize">{settings.quality}</span> quality ·{' '}
              {settings.format.toUpperCase()}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setIsExpanded((prev) => !prev)}
          aria-expanded={isExpanded}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
        >
          <span>{isExpanded ? 'Hide Options' : 'Configure'}</span>
          {isExpanded ? (
            <ChevronUp className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          )}
        </button>
      </div>

      {isExpanded && (
        <div className="pt-5 border-t border-slate-200 space-y-5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700">Quick Presets</span>
              <span className="text-xs text-slate-500">
                {!activePreset
                  ? 'Custom settings'
                  : privacyMode === 'local-only'
                    ? 'Fast 720p Draft for browser exports'
                    : 'Full HD 1080p for Cloud & Helper'}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              {EXPORT_PRESETS.map((preset) => {
                const isSelected = preset.id === activePresetId;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      onChange({
                        ...settings,
                        ...preset.settings,
                      })
                    }
                    className={`text-left px-3 py-2.5 rounded-lg border transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                      isSelected
                        ? 'border-blue-600 bg-blue-50/70 text-slate-900'
                        : 'border-slate-200 bg-slate-50/60 text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <div className="text-xs font-semibold whitespace-nowrap truncate">
                      {preset.label}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500 truncate">
                      {preset.description}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <div className="space-y-2">
              <label
                htmlFor="export-resolution"
                className="block text-xs font-semibold text-slate-700"
              >
                Resolution
              </label>
              <select
                id="export-resolution"
                value={settings.resolution}
                disabled={disabled}
                onChange={(e) => updateField('resolution', e.target.value as ExportResolution)}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600 disabled:bg-slate-100 disabled:text-slate-400"
              >
                {RESOLUTION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <span className="block text-xs font-semibold text-slate-700">Video Quality</span>
              <div
                role="group"
                aria-label="Video quality"
                className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200"
              >
                {QUALITY_OPTIONS.map((opt) => {
                  const isActive = settings.quality === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={disabled}
                      title={opt.hint}
                      onClick={() => updateField('quality', opt.value as ExportQuality)}
                      className={`h-8 px-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed ${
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

            <div className="space-y-2">
              <label htmlFor="export-format" className="block text-xs font-semibold text-slate-700">
                Container Format
              </label>
              <select
                id="export-format"
                value={settings.format}
                disabled={disabled}
                onChange={(e) => updateField('format', e.target.value as ExportFormat)}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600 disabled:bg-slate-100 disabled:text-slate-400"
              >
                {FORMAT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}
    </section>
  );
});
