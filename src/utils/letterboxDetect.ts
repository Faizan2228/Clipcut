export interface SourceCropBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  srcWidth: number;
  srcHeight: number;
  topBarPct: number;
  bottomBarPct: number;
  leftBarPct: number;
  rightBarPct: number;
}

const SAMPLE_FRACTIONS = [0.14, 0.32, 0.5, 0.68, 0.86];
const LUMA_THRESHOLD = 18;
const ACTIVE_PIXEL_RATIO = 0.06;

function makeEvenFloor(n: number): number {
  return Math.max(2, Math.floor(n / 2) * 2);
}

function makeEvenCeil(n: number): number {
  return Math.max(2, Math.ceil(n / 2) * 2);
}

export async function detectActiveVideoBounds(
  sourceUrl: string,
  durationSec: number
): Promise<SourceCropBounds | null> {
  if (!sourceUrl || !Number.isFinite(durationSec) || durationSec <= 0) {
    return null;
  }

  const video = document.createElement('video');
  video.src = sourceUrl;
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';

  try {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        video.removeEventListener('loadeddata', onLoaded);
        video.removeEventListener('error', onError);
      };
      const onLoaded = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error('Failed to load video for letterbox detection.'));
      };
      video.addEventListener('loadeddata', onLoaded);
      video.addEventListener('error', onError);
    });

    const srcWidth = video.videoWidth || 0;
    const srcHeight = video.videoHeight || 0;
    if (srcWidth < 16 || srcHeight < 16) return null;

    const scale = Math.min(1, 320 / srcWidth);
    const sampleW = Math.max(16, Math.round(srcWidth * scale));
    const sampleH = Math.max(16, Math.round(srcHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = sampleW;
    canvas.height = sampleH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    let minY = sampleH;
    let maxY = -1;
    let minX = sampleW;
    let maxX = -1;

    for (const frac of SAMPLE_FRACTIONS) {
      const targetTime = Math.min(Math.max(0.05, durationSec * frac), Math.max(0.05, durationSec - 0.05));
      await new Promise<void>((resolve) => {
        const onSeeked = () => {
          video.removeEventListener('seeked', onSeeked);
          resolve();
        };
        video.addEventListener('seeked', onSeeked);
        video.currentTime = targetTime;
      });

      ctx.drawImage(video, 0, 0, sampleW, sampleH);
      const pixels = ctx.getImageData(0, 0, sampleW, sampleH).data;

      const minRowLitPixels = Math.max(2, Math.floor(sampleW * ACTIVE_PIXEL_RATIO));
      const minColLitPixels = Math.max(2, Math.floor(sampleH * ACTIVE_PIXEL_RATIO));

      for (let y = 0; y < sampleH; y++) {
        let litCount = 0;
        const rowOffset = y * sampleW * 4;
        for (let x = 0; x < sampleW; x++) {
          const i = rowOffset + x * 4;
          const luma = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
          if (luma > LUMA_THRESHOLD) {
            litCount++;
            if (litCount >= minRowLitPixels) {
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
              break;
            }
          }
        }
      }

      for (let x = 0; x < sampleW; x++) {
        let litCount = 0;
        for (let y = 0; y < sampleH; y++) {
          const i = (y * sampleW + x) * 4;
          const luma = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
          if (luma > LUMA_THRESHOLD) {
            litCount++;
            if (litCount >= minColLitPixels) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              break;
            }
          }
        }
      }
    }

    if (maxY <= minY || maxX <= minX) {
      return null;
    }

    // Scale back to original video pixels with slight 2px inset safety margin
    const rawX = Math.floor((minX / sampleW) * srcWidth);
    const rawY = Math.floor((minY / sampleH) * srcHeight);
    const rawRight = Math.ceil(((maxX + 1) / sampleW) * srcWidth);
    const rawBottom = Math.ceil(((maxY + 1) / sampleH) * srcHeight);

    const x = Math.min(srcWidth - 16, Math.max(0, makeEvenFloor(rawX)));
    const y = Math.min(srcHeight - 16, Math.max(0, makeEvenFloor(rawY)));
    const right = Math.min(srcWidth, Math.max(x + 16, makeEvenCeil(rawRight)));
    const bottom = Math.min(srcHeight, Math.max(y + 16, makeEvenCeil(rawBottom)));

    const width = makeEvenFloor(right - x);
    const height = makeEvenFloor(bottom - y);

    if (width < 32 || height < 32) {
      return null;
    }

    const topBarPct = (y / srcHeight) * 100;
    const bottomBarPct = ((srcHeight - (y + height)) / srcHeight) * 100;
    const leftBarPct = (x / srcWidth) * 100;
    const rightBarPct = ((srcWidth - (x + width)) / srcWidth) * 100;

    // Ignore negligible <= 2.5% border noise
    const hasMeaningfulCrop =
      topBarPct > 2.5 || bottomBarPct > 2.5 || leftBarPct > 2.5 || rightBarPct > 2.5;

    if (!hasMeaningfulCrop) {
      return null;
    }

    return {
      x,
      y,
      width,
      height,
      srcWidth,
      srcHeight,
      topBarPct: Math.round(topBarPct * 10) / 10,
      bottomBarPct: Math.round(bottomBarPct * 10) / 10,
      leftBarPct: Math.round(leftBarPct * 10) / 10,
      rightBarPct: Math.round(rightBarPct * 10) / 10,
    };
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}
