import React, { useMemo } from 'react';
import {
  ASPECT_RATIO_OPTIONS,
  AspectRatioOption,
  clampHeadroomPct,
  FramingMode,
  SafeZonePlatform,
} from '../utils/exportPresets';
import type { DetectedSpeakerBox } from '../utils/activeSpeakerReframe';
import type { SourceCropBounds } from '../utils/letterboxDetect';
import { SafeZoneOverlay } from './SafeZoneOverlay';

interface VideoCropOverlayProps {
  videoWidth: number;
  videoHeight: number;
  aspectRatio: AspectRatioOption;
  framingMode: FramingMode;
  cropPositionPct: number;
  focusX?: number;
  offsetY?: number;
  zoom?: number;
  punchInZoom?: boolean;
  cinemaVignette?: boolean;
  headroomPct?: number;
  confidence?: number;
  detectedFaces?: DetectedSpeakerBox[];
  safeZoneOverlay?: SafeZonePlatform;
  stripSourceBars?: boolean;
  sourceCropRect?: SourceCropBounds | null;
  isDynamic?: boolean;
  showModeBadge?: boolean;
  onSelectFocusX?: (focusX: number) => void;
  onSelectOffsetY?: (offsetY: number) => void;
}

export function VideoCropOverlay({
  videoWidth,
  videoHeight,
  aspectRatio,
  framingMode,
  cropPositionPct,
  focusX,
  offsetY = 0,
  zoom = 1,
  punchInZoom = false,
  cinemaVignette = false,
  headroomPct = 16,
  confidence,
  detectedFaces = [],
  safeZoneOverlay = 'off',
  stripSourceBars = false,
  sourceCropRect = null,
  isDynamic = false,
  showModeBadge = true,
  onSelectFocusX,
  onSelectOffsetY,
}: VideoCropOverlayProps) {
  const activeBounds =
    stripSourceBars &&
    sourceCropRect &&
    sourceCropRect.srcWidth === videoWidth &&
    sourceCropRect.srcHeight === videoHeight
      ? sourceCropRect
      : null;

  const geometry = useMemo(() => {
    if (aspectRatio === 'original' || videoWidth <= 0 || videoHeight <= 0) {
      return null;
    }
    const targetOption = ASPECT_RATIO_OPTIONS.find((opt) => opt.value === aspectRatio);
    const targetRatio = targetOption?.ratio;
    if (!targetRatio) return null;

    const effLeftPct = activeBounds ? (activeBounds.x / videoWidth) * 100 : 0;
    const effTopPct = activeBounds ? (activeBounds.y / videoHeight) * 100 : 0;
    const effWidthPct = activeBounds ? (activeBounds.width / videoWidth) * 100 : 100;
    const effHeightPct = activeBounds ? (activeBounds.height / videoHeight) * 100 : 100;

    const effW = activeBounds ? activeBounds.width : videoWidth;
    const effH = activeBounds ? activeBounds.height : videoHeight;
    const sourceRatio = effW / effH;
    const safeZoom = Math.min(1.35, Math.max(1, zoom));

    let cropWidthPct = effWidthPct / safeZoom;
    let cropHeightPct = effHeightPct / safeZoom;
    let leftPct = effLeftPct + (effWidthPct - cropWidthPct) * 0.5;
    let topPct = effTopPct + (effHeightPct - cropHeightPct) * 0.5;

    if (sourceRatio > targetRatio) {
      const boxRatioW = targetRatio / sourceRatio;
      cropWidthPct = (effWidthPct * boxRatioW) / safeZoom;
      cropHeightPct = effHeightPct / safeZoom;
      leftPct = effLeftPct + (effWidthPct - cropWidthPct) * Math.min(1, Math.max(0, cropPositionPct / 100));
      const yNorm = Math.min(1, Math.max(-1, offsetY / 100));
      topPct = effTopPct + ((effHeightPct - cropHeightPct) / 2) * (1 + yNorm);
    } else if (sourceRatio < targetRatio) {
      const boxRatioH = sourceRatio / targetRatio;
      cropHeightPct = (effHeightPct * boxRatioH) / safeZoom;
      cropWidthPct = effWidthPct / safeZoom;
      const yNorm = Math.min(1, Math.max(-1, offsetY / 100));
      topPct = effTopPct + ((effHeightPct - cropHeightPct) / 2) * (1 + yNorm);
    }

    return {
      cropWidthPct,
      cropHeightPct,
      leftPct,
      topPct,
      rightMaskPct: Math.max(0, 100 - leftPct - cropWidthPct),
      bottomMaskPct: Math.max(0, 100 - topPct - cropHeightPct),
      isHorizontalCrop: sourceRatio > targetRatio + 0.005,
    };
  }, [activeBounds, aspectRatio, cropPositionPct, offsetY, videoHeight, videoWidth, zoom]);

  if (!geometry) {
    if (!activeBounds) return null;
    const topPct = (activeBounds.y / videoHeight) * 100;
    const bottomPct = Math.max(0, 100 - ((activeBounds.y + activeBounds.height) / videoHeight) * 100);
    return (
      <div aria-hidden="true" className="absolute inset-0 pointer-events-none">
        {topPct > 0.2 && <div className="absolute inset-x-0 top-0 bg-amber-500/20 border-b border-amber-400/70" style={{ height: `${topPct}%` }} />}
        {bottomPct > 0.2 && <div className="absolute inset-x-0 bottom-0 bg-amber-500/20 border-t border-amber-400/70" style={{ height: `${bottomPct}%` }} />}
        {showModeBadge && (
          <div className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-slate-950/85 text-amber-200 font-mono text-[11px] tabular-nums">
            Stripping baked-in bars ({activeBounds.width}×{activeBounds.height})
          </div>
        )}
      </div>
    );
  }

  const updateFromPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    if (onSelectFocusX) {
      const pctX = Math.round(
        Math.min(100, Math.max(0, ((e.clientX - rect.left) / rect.width) * 100))
      );
      onSelectFocusX(pctX);
    }
    if (onSelectOffsetY) {
      const pctY = Math.round(
        Math.min(100, Math.max(-100, (((e.clientY - rect.top) / rect.height) - 0.5) * 200))
      );
      onSelectOffsetY(pctY);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!onSelectFocusX && !onSelectOffsetY) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors on synthetic events
    }
    updateFromPointer(e);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!onSelectFocusX && !onSelectOffsetY) return;
    if (e.buttons === 1 || e.pointerType === 'touch') {
      updateFromPointer(e);
    }
  };

  const displayPct = focusX !== undefined ? Math.round(focusX) : cropPositionPct;
  const confPct = confidence !== undefined ? Math.round(confidence * 100) : null;

  if (framingMode === 'letterbox') {
    return (
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none border border-white/25"
      >
        {onSelectOffsetY && (
          <div
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            title="Drag vertically to adjust frame Y position"
            className="absolute inset-x-0 top-0 bottom-12 z-[12] pointer-events-auto cursor-ns-resize"
          />
        )}
        {safeZoneOverlay !== 'off' && (
          <div className="absolute inset-0 z-[18] pointer-events-none">
            <SafeZoneOverlay platform={safeZoneOverlay} />
          </div>
        )}
        {showModeBadge && (
          <div className="absolute top-2.5 left-2.5 z-[22] pointer-events-none px-2 py-1 rounded bg-slate-950/85 text-white font-mono text-[11px] tabular-nums whitespace-nowrap">
            {aspectRatio} Fit (Black Bars){isDynamic ? ' · Per-cut' : ''}
          </div>
        )}
      </div>
    );
  }

  if (framingMode === 'blur-fit') {
    return (
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none border-2 border-dashed border-sky-400/75"
      >
        {cinemaVignette && (
          <div
            className="absolute inset-0 z-0 pointer-events-none"
            style={{
              background:
                'radial-gradient(ellipse at center, transparent 48%, rgba(0,0,0,0.58) 100%)',
            }}
          />
        )}
        {(onSelectFocusX || onSelectOffsetY) && (
          <div
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            title="Drag vertically to adjust frame Y offset or click subject to aim Crop"
            className="absolute inset-x-0 top-0 bottom-12 z-[12] pointer-events-auto cursor-ns-resize"
          />
        )}
        {safeZoneOverlay !== 'off' && (
          <div className="absolute inset-0 z-[18] pointer-events-none">
            <SafeZoneOverlay platform={safeZoneOverlay} />
          </div>
        )}
        <div className="absolute top-2.5 left-2.5 z-[22] pointer-events-none flex items-center gap-1.5">
          {showModeBadge && (
            <div className="px-2 py-1 rounded bg-slate-950/80 text-white font-mono text-[11px] tabular-nums">
              {aspectRatio} Cinema Blur-Fit{cinemaVignette ? ' · Vignette' : ''}
              {isDynamic ? ' · Per-cut' : ''}
            </div>
          )}
          {offsetY !== 0 && (
            <div className="px-1.5 py-0.5 rounded bg-sky-600/90 text-white font-mono text-[10px] tabular-nums">
              Y {offsetY > 0 ? `+${offsetY}` : offsetY}%
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div aria-hidden="true" className="absolute inset-0 pointer-events-none overflow-hidden">
      {/* Left dim mask */}
      {geometry.leftPct > 0.1 && (
        <div
          className="absolute inset-y-0 left-0 bg-black/58"
          style={{ width: `${geometry.leftPct}%` }}
        />
      )}

      {/* Right dim mask */}
      {geometry.rightMaskPct > 0.1 && (
        <div
          className="absolute inset-y-0 right-0 bg-black/58"
          style={{ width: `${geometry.rightMaskPct}%` }}
        />
      )}

      {/* Top dim mask */}
      {geometry.topPct > 0.1 && (
        <div
          className="absolute top-0 bg-black/58"
          style={{
            left: `${geometry.leftPct}%`,
            width: `${geometry.cropWidthPct}%`,
            height: `${geometry.topPct}%`,
          }}
        />
      )}

      {/* Bottom dim mask */}
      {geometry.bottomMaskPct > 0.1 && (
        <div
          className="absolute bottom-0 bg-black/58"
          style={{
            left: `${geometry.leftPct}%`,
            width: `${geometry.cropWidthPct}%`,
            height: `${geometry.bottomMaskPct}%`,
          }}
        />
      )}

      {/* Detected face bounding boxes + confidence tags (from Auto Reframe) */}
      {detectedFaces.map((face, idx) => {
        const left = face.x0 * 100;
        const top = face.y0 * 100;
        const width = Math.max(4, (face.x1 - face.x0) * 100);
        const height = Math.max(6, (face.y1 - face.y0) * 100);
        return (
          <div
            key={`face-${idx}`}
            className="absolute z-[10] rounded border border-emerald-400/75 bg-emerald-400/5 pointer-events-none"
            style={{
              left: `${left}%`,
              top: `${top}%`,
              width: `${width}%`,
              height: `${height}%`,
            }}
          >
            <span className="absolute -top-4 left-0 px-1 py-0 rounded bg-emerald-600/90 text-[9px] font-mono font-semibold text-white whitespace-nowrap">
              {face.isRealFace ? `Face ${idx + 1}` : `Spk ${idx + 1}`} · {Math.round(face.confidence * 100)}%
            </span>
          </div>
        );
      })}

      {/* Active 9:16 crop boundary with headroom guide & draggable edge handles */}
      <div
        className="absolute z-[11] border-2 border-blue-400 shadow-[0_0_0_1px_rgba(255,255,255,0.4)] pointer-events-none"
        style={{
          left: `${geometry.leftPct}%`,
          top: `${geometry.topPct}%`,
          width: `${geometry.cropWidthPct}%`,
          height: `${geometry.cropHeightPct}%`,
        }}
      >
        {/* Subtle rule-of-thirds guides */}
        <div className="absolute inset-y-0 left-1/3 w-px bg-white/18" />
        <div className="absolute inset-y-0 left-2/3 w-px bg-white/18" />
        <div className="absolute inset-x-0 top-1/3 h-px bg-white/18" />
        <div className="absolute inset-x-0 top-2/3 h-px bg-white/18" />

        {/* Headroom safe-line (>= 15% guaranteed) */}
        <div
          className="absolute inset-x-0 border-t border-dashed border-amber-300/70"
          style={{ top: `${clampHeadroomPct(headroomPct)}%` }}
        />

        {/* Draggable visual edge handles */}
        <div className="absolute -left-1.5 top-1/2 -translate-y-1/2 w-2.5 h-8 rounded-full bg-blue-500 border border-white shadow" />
        <div className="absolute -right-1.5 top-1/2 -translate-y-1/2 w-2.5 h-8 rounded-full bg-blue-500 border border-white shadow" />
        <div className="absolute left-1/2 -translate-x-1/2 -top-1.5 h-2.5 w-8 rounded-full bg-blue-500 border border-white shadow" />
        <div className="absolute left-1/2 -translate-x-1/2 -bottom-1.5 h-2.5 w-8 rounded-full bg-blue-500 border border-white shadow" />

        {/* Isolated Safe-Zone preview layer (above crop guides & drag stage, below badges & captions) */}
        {safeZoneOverlay !== 'off' && (
          <div className="absolute inset-0 z-[18] pointer-events-none">
            <SafeZoneOverlay platform={safeZoneOverlay} />
          </div>
        )}

        {/* Top tags inside crop box */}
        <div className="absolute top-1.5 left-1.5 right-1.5 z-[22] flex flex-wrap items-center justify-between gap-1 pointer-events-none">
          {showModeBadge && (
            <div className="px-1.5 py-0.5 rounded bg-slate-950/85 text-white font-mono text-[10px] tabular-nums whitespace-nowrap">
              {aspectRatio} X{displayPct}%
              {offsetY !== 0 ? ` Y${offsetY > 0 ? `+${offsetY}` : offsetY}%` : ''}
            </div>
          )}
          {confPct !== null && (
            <div className="px-1.5 py-0.5 rounded bg-emerald-600/90 text-white font-mono text-[10px] font-semibold tabular-nums whitespace-nowrap">
              Speaker {confPct}%
            </div>
          )}
          {(punchInZoom || zoom > 1.01) && (
            <div className="px-1.5 py-0.5 rounded bg-blue-600/90 text-white font-mono text-[10px] font-semibold tabular-nums whitespace-nowrap">
              {punchInZoom ? 'Punch 1.0→1.08×' : `${zoom.toFixed(2)}×`}
            </div>
          )}
        </div>
      </div>

      {/* Subject Focus X vertical target marker */}
      {geometry.isHorizontalCrop && (
        <div
          className="absolute top-0 bottom-12 z-[11] w-px bg-blue-400/70 pointer-events-none"
          style={{ left: `${displayPct}%` }}
        >
          <div className="w-2.5 h-2.5 -ml-[4px] mt-1 rounded-full bg-blue-500 border border-white shadow-sm" />
        </div>
      )}

      {/* Draggable X/Y interactive surface above native controls bar */}
      {(onSelectFocusX || onSelectOffsetY) && (
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          title="Drag horizontally for Focus X or vertically for headroom Y offset"
          className="absolute inset-x-0 top-0 bottom-12 z-[12] pointer-events-auto cursor-move"
        />
      )}
    </div>
  );
}
