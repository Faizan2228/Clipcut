import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Server,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { GeneratedClip } from '../types/studio';
import { buildShotPlanFromClip } from '../utils/shotPlanBuilder';

export interface DrawerLogEntry {
  id: string | number;
  timestamp: string;
  level: 'info' | 'success' | 'error' | 'default' | 'ffmpeg';
  message: string;
}

interface AdvancedLogsDrawerProps {
  open: boolean;
  onClose: () => void;
  logs: DrawerLogEntry[];
  onClearLogs: () => void;
  isCoreLoaded: boolean;
  isCrossOriginIsolated: boolean;
  activeClip: GeneratedClip | null;
  clips: GeneratedClip[];
  onOpenBackendSettings: () => void;
}

export const AdvancedLogsDrawer = React.memo(function AdvancedLogsDrawer({
  open,
  onClose,
  logs,
  onClearLogs,
  isCoreLoaded,
  isCrossOriginIsolated,
  activeClip,
  clips,
  onOpenBackendSettings,
}: AdvancedLogsDrawerProps) {
  const [selectedClipId, setSelectedClipId] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<'logs' | 'plan' | null>(null);

  const inspectedClip = useMemo(() => {
    if (selectedClipId) {
      const found = clips.find((c) => c.id === selectedClipId);
      if (found) return found;
    }
    return activeClip ?? clips[0] ?? null;
  }, [activeClip, clips, selectedClipId]);

  const shotPlanJson = useMemo(() => {
    if (!inspectedClip) return '';
    try {
      const plan = buildShotPlanFromClip(inspectedClip, inspectedClip.renderRevision ?? 1);
      return JSON.stringify(plan, null, 2);
    } catch {
      return '';
    }
  }, [inspectedClip]);

  if (!open) return null;

  const copyText = (text: string, key: 'logs' | 'plan') => {
    if (!text) return;
    navigator.clipboard?.writeText(text).then(
      () => {
        setCopiedKey(key);
        window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
      },
      () => undefined
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/35"
      role="dialog"
      aria-modal="true"
      aria-label="Advanced and logs"
    >
      <button
        type="button"
        aria-label="Close drawer"
        onClick={onClose}
        className="flex-1 cursor-default"
      />
      <aside className="w-full max-w-xl bg-white border-l border-slate-200 h-full flex flex-col shadow-2xl">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Terminal className="w-4 h-4 text-slate-600 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-900">Advanced &amp; Logs</h2>
              <p className="text-xs text-slate-500 truncate">
                Technical diagnostics, export server settings, and ShotPlan JSON
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Advanced and Logs"
            className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Runtime & Server Diagnostics */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-900">Export Engine Details</h3>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenBackendSettings();
                }}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <Server className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Configure Cloud / Helper</span>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                <div className="text-slate-500">Browser video engine</div>
                <div className="mt-0.5 font-mono font-medium text-slate-900 tabular-nums">
                  {isCoreLoaded ? 'Loaded (ffmpeg.wasm)' : 'Idle (loads on export)'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                <div className="text-slate-500">Cross-origin isolation</div>
                <div
                  className={`mt-0.5 font-mono font-medium tabular-nums ${
                    isCrossOriginIsolated ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  COI: {isCrossOriginIsolated ? 'true' : 'false'}
                </div>
              </div>
            </div>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              Bulk ZIP downloads use fast uncompressed storage (<code className="font-mono">STORE · level 0</code>) and fall back to staggered downloads above 350 MB. Local browser exports default to 720p Draft for speed; Cloud and Local Helper use 1080×1920.
            </p>
          </div>

          {/* Raw FFmpeg Logs */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-900">Raw FFmpeg Logs</h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={logs.length === 0}
                  onClick={() =>
                    copyText(
                      logs.map((l) => `[${l.timestamp}] ${l.message}`).join('\n'),
                      'logs'
                    )
                  }
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md border border-slate-200 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
                >
                  {copiedKey === 'logs' ? (
                    <Check className="w-3 h-3 text-emerald-600" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedKey === 'logs' ? 'Copied' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  disabled={logs.length === 0}
                  onClick={onClearLogs}
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md border border-slate-200 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Clear</span>
                </button>
              </div>
            </div>
            <div className="bg-slate-950 text-slate-200 rounded-lg p-3.5 font-mono text-[11px] h-56 overflow-y-auto space-y-1 leading-relaxed tabular-nums">
              {logs.length === 0 ? (
                <div className="text-slate-500">No log entries yet.</div>
              ) : (
                logs.map((entry) => (
                  <div key={entry.id} className="break-all">
                    <span className="text-slate-500 mr-2">[{entry.timestamp}]</span>
                    <span
                      className={
                        entry.level === 'error'
                          ? 'text-red-400'
                          : entry.level === 'success'
                            ? 'text-emerald-400'
                            : entry.level === 'info'
                              ? 'text-sky-300'
                              : 'text-slate-300'
                      }
                    >
                      {entry.message}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* ShotPlan JSON Inspector */}
          {clips.length > 0 && inspectedClip && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-900">ShotPlan JSON</h3>
                <div className="flex items-center gap-2">
                  {clips.length > 1 && (
                    <select
                      aria-label="Choose clip ShotPlan"
                      value={inspectedClip.id}
                      onChange={(e) => setSelectedClipId(e.target.value)}
                      className="h-7 px-2 rounded-md border border-slate-300 bg-white text-[11px] text-slate-700 max-w-[180px]"
                    >
                      {clips.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    onClick={() => copyText(shotPlanJson, 'plan')}
                    className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md border border-slate-200 text-[11px] font-medium text-slate-600 hover:bg-slate-50 whitespace-nowrap"
                  >
                    {copiedKey === 'plan' ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>{copiedKey === 'plan' ? 'Copied' : 'Copy JSON'}</span>
                  </button>
                </div>
              </div>
              <pre className="bg-slate-950 text-slate-200 rounded-lg p-3.5 font-mono text-[11px] max-h-60 overflow-auto leading-relaxed">
                {shotPlanJson || 'No ShotPlan available.'}
              </pre>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
});
