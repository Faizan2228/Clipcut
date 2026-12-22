import React, { useEffect, useRef } from 'react';
import type { AspectRatioOption, SafeZonePlatform } from '../utils/exportPresets';
import { ASPECT_RATIO_OPTIONS } from '../utils/exportPresets';
import type { SourceCropBounds } from '../utils/letterboxDetect';
import { SafeZoneOverlay } from './SafeZoneOverlay';

interface SplitScreenPreviewProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  videoWidth: number;
  videoHeight: number;
  aspectRatio: AspectRatioOption;
  topFocusX: number;
  bottomFocusX: number;
  topZoom?: number;
  bottomZoom?: number;
  topOffsetY?: number;
  bottomOffsetY?: number;
  splitDivider?: boolean;
  splitGapPx?: number;
  currentTime: number;
  safeZoneOverlay: SafeZonePlatform;
  stripSourceBars?: boolean;
  sourceCropRect?: SourceCropBounds | null;
  isDynamic?: boolean;
  showModeBadge?: boolean;
  onSelectHalfFocusX?: (half: 'top' | 'bottom', focusX: number) => void;
  onSelectHalfOffsetY?: (half: 'top' | 'bottom', offsetY: number) => void;
}

function drawHalfCrop(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  srcX: number,
  srcY: number,
  srcW: number,
  srcH: number,
  focusX: number,
  zoom: number,
  offsetY: number,
  destY: number,
  destW: number,
  destH: number
) {
  const halfRatio = destW / destH;
  const srcRatio = srcW / srcH;
  const safeZoom = Math.min(1.35, Math.max(1, zoom));

  let sw = srcW;
  let sh = srcH;
  let sx = srcX;
  let sy = srcY;

  if (srcRatio > halfRatio) {
    sh = srcH / safeZoom;
    sw = sh * halfRatio;
  } else {
    sw = srcW / safeZoom;
    sh = sw / halfRatio;
  }

  const focusRatio = Math.min(1, Math.max(0, focusX / 100));
  const maxOffsetX = Math.max(0, srcW - sw);
  sx = srcX + Math.min(maxOffsetX, Math.max(0, focusRatio * srcW - sw / 2));

  const yNorm = Math.min(1, Math.max(-1, offsetY / 100));
  const maxOffsetY = Math.max(0, srcH - sh);
  sy = srcY + Math.min(maxOffsetY, Math.max(0, (maxOffsetY / 2) * (1 + yNorm)));

  ctx.drawImage(video, sx, sy, sw, sh, 0, destY, destW, destH);
}

export function SplitScreenPreview({
  videoRef,
  videoWidth,
  videoHeight,
  aspectRatio,
  topFocusX,
  bottomFocusX,
  topZoom = 1,
  bottomZoom = 1,
  topOffsetY = 0,
  bottomOffsetY = 0,
  splitDivider = true,
  splitGapPx = 4,
  currentTime,
  safeZoneOverlay,
  stripSourceBars = false,
  sourceCropRect = null,
  isDynamic = false,
  showModeBadge = true,
  onSelectHalfFocusX,
  onSelectHalfOffsetY,
}: SplitScreenPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const targetRatio =
    ASPECT_RATIO_OPTIONS.find((o) => o.value === aspectRatio)?.ratio ?? 9 / 16;

  const canvasWidth = 360;
  const canvasHeight = Math.max(2, Math.round((canvasWidth / targetRatio) / 2) * 2);

  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || videoWidth <= 0 || videoHeight <= 0) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;

    const renderFrame = () => {
      if (video.readyState >= 2) {
        const useBounds =
          stripSourceBars &&
          sourceCropRect &&
          sourceCropRect.srcWidth === videoWidth &&
          sourceCropRect.srcHeight === videoHeight;

        const srcX = useBounds ? sourceCropRect.x : 0;
        const srcY = useBounds ? sourceCropRect.y : 0;
        const srcW = useBounds ? sourceCropRect.width : videoWidth;
        const srcH = useBounds ? sourceCropRect.height : videoHeight;

        const halfH = canvas.height / 2;
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        drawHalfCrop(
          ctx,
          video,
          srcX,
          srcY,
          srcW,
          srcH,
          topFocusX,
          topZoom,
          topOffsetY,
          0,
          canvas.width,
          halfH
        );
        drawHalfCrop(
          ctx,
          video,
          srcX,
          srcY,
          srcW,
          srcH,
          bottomFocusX,
          bottomZoom,
          bottomOffsetY,
          halfH,
          canvas.width,
          halfH
        );
      }

      if (!video.paused && !video.ended) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    renderFrame();

    const handleFrameEvent = () => renderFrame();
    const handlePlay = () => {
      rafId = requestAnimationFrame(renderFrame);
    };
    const handleStop = () => {
      cancelAnimationFrame(rafId);
      renderFrame();
    };

    video.addEventListener('seeked', handleFrameEvent);
    video.addEventListener('loadeddata', handleFrameEvent);
    video.addEventListener('play', handlePlay);
    video.addEventListener('pause', handleStop);
    video.addEventListener('ended', handleStop);

    return () => {
      cancelAnimationFrame(rafId);
      video.removeEventListener('seeked', handleFrameEvent);
      video.removeEventListener('loadeddata', handleFrameEvent);
      video.removeEventListener('play', handlePlay);
      video.removeEventListener('pause', handleStop);
      video.removeEventListener('ended', handleStop);
    };
  }, [
    bottomFocusX,
    bottomOffsetY,
    bottomZoom,
    currentTime,
    sourceCropRect,
    stripSourceBars,
    topFocusX,
    topOffsetY,
    topZoom,
    videoHeight,
    videoRef,
    videoWidth,
  ]);

  const handleHalfPointer = (
    half: 'top' | 'bottom',
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    if (onSelectHalfFocusX) {
      const pctX = Math.round(
        Math.min(100, Math.max(0, ((e.clientX - rect.left) / rect.width) * 100))
      );
      onSelectHalfFocusX(half, pctX);
    }
    if (onSelectHalfOffsetY) {
      const pctY = Math.round(
        Math.min(100, Math.max(-100, (((e.clientY - rect.top) / rect.height) - 0.5) * 200))
      );
      onSelectHalfOffsetY(half, pctY);
    }
  };

  return (
    <div className="relative h-full w-full bg-black overflow-hidden border border-white/25">
      <canvas
        ref={canvasRef}
        width={canvasWidth}
        height={canvasHeight}
        className="w-full h-full block pointer-events-none"
      />

      {/* Editorial split divider with optional subtle gap & shadow */}
      {splitDivider && (
        <div
          aria-hidden="true"
          className="absolute inset-x-0 top-1/2 -translate-y-1/2 z-[10] pointer-events-none flex items-center justify-center shadow-[0_0_8px_rgba(0,0,0,0.85)] bg-black/85"
          style={{ height: `${Math.max(1, splitGapPx)}px` }}
        >
          <div className="w-full h-px bg-white/45" />
        </div>
      )}

      {/* Interactive top & bottom half aim/drag zones */}
      {(onSelectHalfFocusX || onSelectHalfOffsetY) && (
        <>
          <div
            onPointerDown={(e) => {
              e.preventDefault();
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // Ignore capture failure
              }
              handleHalfPointer('top', e);
            }}
            onPointerMove={(e) => {
              if (e.buttons === 1 || e.pointerType === 'touch') {
                handleHalfPointer('top', e);
              }
            }}
            title="Drag horizontally for Top Speaker X% or vertically for Top Y offset"
            className="absolute inset-x-0 top-0 h-1/2 z-[12] pointer-events-auto cursor-move"
          />
          <div
            onPointerDown={(e) => {
              e.preventDefault();
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // Ignore capture failure
              }
              handleHalfPointer('bottom', e);
            }}
            onPointerMove={(e) => {
              if (e.buttons === 1 || e.pointerType === 'touch') {
                handleHalfPointer('bottom', e);
              }
            }}
            title="Drag horizontally for Bottom Speaker X% or vertically for Bottom Y offset"
            className="absolute inset-x-0 top-1/2 bottom-10 z-[12] pointer-events-auto cursor-move"
          />
        </>
      )}

      {/* Isolated Safe-Zone preview layer */}
      {safeZoneOverlay !== 'off' && (
        <div className="absolute inset-0 z-[18] pointer-events-none">
          <SafeZoneOverlay platform={safeZoneOverlay} />
        </div>
      )}

      {/* Subtle pane tags */}
      <div
        aria-hidden="true"
        className="absolute top-1.5 left-1.5 z-[22] px-1.5 py-0.5 rounded bg-slate-950/80 text-white font-mono text-[9px] tabular-nums pointer-events-none"
      >
        Top {Math.round(topFocusX)}%{topZoom > 1.01 ? ` · ${topZoom.toFixed(2)}×` : ''}
      </div>
      <div
        aria-hidden="true"
        className="absolute top-1/2 mt-1.5 left-1.5 z-[22] px-1.5 py-0.5 rounded bg-slate-950/80 text-white font-mono text-[9px] tabular-nums pointer-events-none"
      >
        Bot {Math.round(bottomFocusX)}%{bottomZoom > 1.01 ? ` · ${bottomZoom.toFixed(2)}×` : ''}
      </div>

      {showModeBadge && (
        <div
          aria-hidden="true"
          className="absolute top-2.5 right-2.5 z-[22] px-2 py-0.5 rounded bg-slate-950/85 text-white font-mono text-[11px] tabular-nums pointer-events-none whitespace-nowrap"
        >
          {aspectRatio} Editorial Split{isDynamic ? ' · Per-cut' : ''}
        </div>
      )}
    </div>
  );
}
