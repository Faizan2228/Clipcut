import React, { useState } from 'react';
import { Cloud, Server, ShieldCheck, X } from 'lucide-react';
import {
  BackendSettings,
  DEFAULT_LOCAL_HELPER_URL,
  getEnvCloudApiBaseUrl,
} from '../services/cloudRender';

interface BackendSettingsModalProps {
  settings: BackendSettings;
  onSave: (next: BackendSettings) => void;
  onClose: () => void;
}

export const BackendSettingsModal: React.FC<BackendSettingsModalProps> = ({
  settings,
  onSave,
  onClose,
}) => {
  const [cloudUrl, setCloudUrl] = useState(settings.cloudApiBaseUrl);
  const [helperUrl, setHelperUrl] = useState(settings.localHelperBaseUrl || DEFAULT_LOCAL_HELPER_URL);
  const [validationError, setValidationError] = useState<string | null>(null);
  const envCloudUrl = getEnvCloudApiBaseUrl();

  const validateOptionalUrl = (raw: string, label: string): string | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return `${label} must start with http:// or https://`;
      }
      return null;
    } catch {
      return `${label} is not a valid URL`;
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cloudErr = validateOptionalUrl(cloudUrl, 'Cloud Server URL');
    if (cloudErr) {
      setValidationError(cloudErr);
      return;
    }
    const helperErr = validateOptionalUrl(helperUrl, 'Local Helper URL');
    if (helperErr) {
      setValidationError(helperErr);
      return;
    }
    setValidationError(null);
    onSave({
      cloudApiBaseUrl: cloudUrl.trim(),
      localHelperBaseUrl: helperUrl.trim() || DEFAULT_LOCAL_HELPER_URL,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Render Engine and Backend Settings"
    >
      <form
        onSubmit={handleSubmit}
        className="bg-white border border-slate-200 rounded-xl shadow-2xl w-full max-w-lg overflow-hidden"
      >
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">
            Render Engine &amp; Backend Endpoints
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
            <p className="leading-relaxed">
              <strong>Browser mode</strong> keeps everything private on your device with no upload.
              Leave Cloud blank to stay in Browser mode.
            </p>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="cloud-api-base-url"
              className="flex items-center gap-1.5 font-semibold text-slate-800"
            >
              <Cloud className="w-3.5 h-3.5 text-blue-600" />
              <span>Cloud Export Server URL</span>
            </label>
            <input
              id="cloud-api-base-url"
              type="url"
              value={cloudUrl}
              onChange={(e) => setCloudUrl(e.target.value)}
              placeholder={envCloudUrl || 'https://api.example.com'}
              className="w-full h-9 px-3 rounded-lg border border-slate-300 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <p className="text-[11px] text-slate-500">
              {envCloudUrl
                ? `Default from VITE_API_BASE_URL: ${envCloudUrl}`
                : 'Optional. Leave blank to export in your browser, or enter your cloud export server URL.'}
            </p>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="local-helper-base-url"
              className="flex items-center gap-1.5 font-semibold text-slate-800"
            >
              <Server className="w-3.5 h-3.5 text-slate-600" />
              <span>Local Helper URL</span>
            </label>
            <input
              id="local-helper-base-url"
              type="url"
              value={helperUrl}
              onChange={(e) => setHelperUrl(e.target.value)}
              placeholder={DEFAULT_LOCAL_HELPER_URL}
              className="w-full h-9 px-3 rounded-lg border border-slate-300 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <p className="text-[11px] text-slate-500">
              Optional desktop helper running on your computer for faster full HD exports.
            </p>
          </div>

          {validationError && (
            <div className="p-2.5 rounded-lg border border-red-200 bg-red-50 text-red-700 font-medium">
              {validationError}
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 h-8 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 h-8 rounded-lg bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Save Settings
          </button>
        </div>
      </form>
    </div>
  );
};
