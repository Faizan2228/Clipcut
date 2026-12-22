import React, { useState } from 'react';
import { AlertCircle, Check, Copy, RotateCcw, Scissors, SlidersHorizontal, X } from 'lucide-react';
import { describeErrorForUser, type ErrorRecoveryActionKind } from '../utils/userMessages';

interface RecoveryErrorCardProps {
  rawError: string;
  isLocalMode?: boolean;
  onRetry?: () => void;
  onSwitchTo720p?: () => void;
  onTrimIntro?: () => void;
  onDismiss?: () => void;
  compact?: boolean;
}

export const RecoveryErrorCard = React.memo(function RecoveryErrorCard({
  rawError,
  isLocalMode = false,
  onRetry,
  onSwitchTo720p,
  onTrimIntro,
  onDismiss,
  compact = false,
}: RecoveryErrorCardProps) {
  const [copied, setCopied] = useState(false);
  const descriptor = describeErrorForUser(rawError, { isLocalMode });

  const runAction = (kind: ErrorRecoveryActionKind) => {
    if (kind === 'retry' && onRetry) {
      onRetry();
      return;
    }
    if (kind === 'draft-720p' && onSwitchTo720p) {
      onSwitchTo720p();
      return;
    }
    if (kind === 'trim-intro' && onTrimIntro) {
      onTrimIntro();
      return;
    }
    navigator.clipboard?.writeText(descriptor.rawDetails).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => undefined
    );
  };

  const renderIcon = (kind: ErrorRecoveryActionKind) => {
    if (kind === 'retry') return <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    if (kind === 'draft-720p') return <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    if (kind === 'trim-intro') return <Scissors className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    return copied ? (
      <Check className="w-3.5 h-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
    ) : (
      <Copy className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
    );
  };

  const canHandle = (kind: ErrorRecoveryActionKind) => {
    if (kind === 'retry') return Boolean(onRetry);
    if (kind === 'draft-720p') return Boolean(onSwitchTo720p);
    if (kind === 'trim-intro') return Boolean(onTrimIntro);
    return true;
  };

  const primaryKind: ErrorRecoveryActionKind = canHandle(descriptor.primaryAction.kind)
    ? descriptor.primaryAction.kind
    : 'copy';
  const primaryLabel =
    primaryKind === 'copy'
      ? copied
        ? 'Details Copied'
        : 'Copy Error Details'
      : descriptor.primaryAction.label;

  const secondary =
    descriptor.secondaryAction &&
    descriptor.secondaryAction.kind !== primaryKind &&
    canHandle(descriptor.secondaryAction.kind)
      ? descriptor.secondaryAction
      : null;

  return (
    <div
      className={`rounded-lg border border-red-200 bg-red-50/90 text-red-950 ${
        compact ? 'px-3 py-2.5 space-y-2' : 'p-4 space-y-3'
      }`}
      role="alert"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0 space-y-0.5">
            <div className="text-xs font-semibold text-red-900">{descriptor.title}</div>
            <p className="text-xs text-red-800/90 leading-relaxed">{descriptor.reason}</p>
          </div>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss error"
            className="text-red-500 hover:text-red-800 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 pl-6">
        <button
          type="button"
          onClick={() => runAction(primaryKind)}
          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-red-700 text-xs font-semibold text-white hover:bg-red-800 transition-colors whitespace-nowrap"
        >
          {renderIcon(primaryKind)}
          <span>{primaryLabel}</span>
        </button>

        {secondary && (
          <button
            type="button"
            onClick={() => runAction(secondary.kind)}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-red-300 bg-white text-xs font-medium text-red-900 hover:bg-red-50 transition-colors whitespace-nowrap"
          >
            {renderIcon(secondary.kind)}
            <span>
              {secondary.kind === 'copy' && copied ? 'Details Copied' : secondary.label}
            </span>
          </button>
        )}
      </div>
    </div>
  );
});
