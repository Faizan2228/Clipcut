import {
  clampCropFocusXWithSafeMargin,
  clampSpeakerHoldSec,
  type AspectRatioOption,
  type FramingMode,
  type FramingSegment,
  type LowConfidenceFallback,
} from './exportPresets';
import { clamp, roundSeconds } from './time';

export interface ActiveSpeakerReframeOptions {
  videoUrl: string;
  startSec: number;
  endSec: number;
  defaultOffsetY?: number;
  fallbackFocusX?: number;
  topFocusX?: number;
  bottomFocusX?: number;
  /** Desired framing mode ('split' places each speaker in their own pane or falls back to 'crop'). */
  preferredMode?: 'crop' | 'split';
  /** Target aspect ratio used to calculate exact crop/pane widths so seams never split faces. */
  targetAspectRatio?: AspectRatioOption;
  /** Minimum segment duration in seconds to prevent rapid camera switching. */
  minCutDurationSec?: number;
  /** Minimum focusX change (percentage points) required to start a new cut. */
  deadbandPct?: number;
  /** Maximum number of frames to sample per clip. */
  maxSamples?: number;
  /** Safe headroom percentage (6..24%) enforced above detected faces. */
  headroomPct?: number;
  /** Behavior when face confidence drops or a speaker is temporarily lost. */
  lowConfidenceFallback?: LowConfidenceFallback;
  signal?: AbortSignal;
  onProgress?: (pct: number, detail: string) => void;
}

export interface DetectedSpeakerBox {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  centerX: number;
  confidence: number;
  isRealFace: boolean;
}

export interface ActiveSpeakerReframeResult {
  segments: FramingSegment[];
  method: 'face-motion' | 'face-audio' | 'motion';
  effectiveMode: FramingMode;
  fallbackFromSplit: boolean;
  twoSpeakerDetected: boolean;
  splitTopFocusX: number;
  splitBottomFocusX: number;
  usedAudioEnergy: boolean;
  samplesAnalyzed: number;
  seamAvoidedCount: number;
  recommendedOffsetY: number;
  detectedSpeakerCount: number;
  detectedFaces: DetectedSpeakerBox[];
}

interface DetectedFaceBox {
  boundingBox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

interface FaceNormBox {
  x0: number; // 0..1
  x1: number; // 0..1
  y0: number; // 0..1
  y1: number; // 0..1
  centerX: number; // 0..1
  width: number; // 0..1
  area: number;
  isRealFace: boolean;
}

interface BrowserFaceDetector {
  detect(source: HTMLCanvasElement): Promise<DetectedFaceBox[]>;
}

interface RawSample {
  timeSec: number;
  focusX: number;
  confidence: number;
  audioEnergy: number;
  faceBoxes: FaceNormBox[];
  seamAvoided: boolean;
  isSceneCut: boolean;
  isLowConfidence: boolean;
  mode: 'crop' | 'blur-fit';
}

const SCENE_CUT_DIFF_THRESHOLD = 26;
const SCENE_CUT_GRID_DIFF_THRESHOLD = 22;
const BLUR_FIT_DROP_DURATION_SEC = 0.9;

function computeMeanFrameDiff(
  curr: Uint8ClampedArray,
  prev: Uint8ClampedArray | null,
  width?: number,
  height?: number
): number {
  if (!prev || prev.length !== curr.length || curr.length < 4) return 0;
  let total = 0;
  let count = 0;
  // Sample every 16th pixel (stride 64 bytes) for fast, stable scene-cut detection.
  for (let i = 0; i < curr.length; i += 64) {
    total +=
      Math.abs(curr[i] - prev[i]) +
      Math.abs(curr[i + 1] - prev[i + 1]) +
      Math.abs(curr[i + 2] - prev[i + 2]);
    count += 3;
  }
  const meanRgbDiff = count > 0 ? total / count : 0;
  if (!width || !height || width <= 0 || height <= 0) {
    return meanRgbDiff;
  }

  // Also check 6x4 spatial block luma shifts so camera cuts in darker studio rooms
  // (where global mean RGB diff can hover around 18..25) are still detected cleanly
  // without false positives from small hand gestures.
  const cols = 6;
  const rows = 4;
  let blocksChanged = 0;
  let blockLumaSum = 0;
  for (let r = 0; r < rows; r++) {
    const y0 = Math.floor((r / rows) * height);
    const y1 = Math.floor(((r + 1) / rows) * height);
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor((c / cols) * width);
      const x1 = Math.floor(((c + 1) / cols) * width);
      let currSum = 0;
      let prevSum = 0;
      let px = 0;
      const stepY = Math.max(1, Math.floor((y1 - y0) / 4));
      const stepX = Math.max(1, Math.floor((x1 - x0) / 4));
      for (let y = y0; y < y1; y += stepY) {
        const rowOff = y * width * 4;
        for (let x = x0; x < x1; x += stepX) {
          const i = rowOff + x * 4;
          currSum += curr[i] * 0.299 + curr[i + 1] * 0.587 + curr[i + 2] * 0.114;
          prevSum += prev[i] * 0.299 + prev[i + 1] * 0.587 + prev[i + 2] * 0.114;
          px++;
        }
      }
      const delta = px > 0 ? Math.abs(currSum - prevSum) / px : 0;
      blockLumaSum += delta;
      if (delta >= 18) blocksChanged++;
    }
  }
  const meanBlockLumaDiff = blockLumaSum / (cols * rows);
  if (blocksChanged >= Math.ceil(cols * rows * 0.55) && meanBlockLumaDiff >= SCENE_CUT_GRID_DIFF_THRESHOLD) {
    return Math.max(meanRgbDiff, SCENE_CUT_DIFF_THRESHOLD);
  }
  return meanRgbDiff;
}

async function refineSceneCutTimeSec(
  video: HTMLVideoElement,
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  beforeSec: number,
  afterSec: number,
  beforePixels: Uint8ClampedArray
): Promise<{ cutTimeSec: number; postCutPixels: Uint8ClampedArray }> {
  let lo = beforeSec;
  let hi = afterSec;
  let hiPixels: Uint8ClampedArray | null = null;

  // 4 binary steps narrow a 1.0s gap down to ~0.06s (1–2 frames at 30fps).
  for (let step = 0; step < 4 && hi - lo > 0.05; step++) {
    const mid = (lo + hi) / 2;
    await seekVideoElement(video, mid);
    try {
      ctx.drawImage(video, 0, 0, width, height);
    } catch {
      break;
    }
    const midPixels = new Uint8ClampedArray(ctx.getImageData(0, 0, width, height).data);
    const diffFromBefore = computeMeanFrameDiff(midPixels, beforePixels, width, height);
    if (diffFromBefore >= SCENE_CUT_DIFF_THRESHOLD) {
      hi = mid;
      hiPixels = midPixels;
    } else {
      lo = mid;
    }
  }

  const cutTimeSec = roundSeconds(hi);
  if (!hiPixels) {
    await seekVideoElement(video, cutTimeSec);
    ctx.drawImage(video, 0, 0, width, height);
    hiPixels = new Uint8ClampedArray(ctx.getImageData(0, 0, width, height).data);
  }
  return { cutTimeSec, postCutPixels: hiPixels };
}

const ASPECT_RATIO_NUMERIC: Record<Exclude<AspectRatioOption, 'original'>, number> = {
  '9:16': 9 / 16,
  '4:5': 4 / 5,
  '1:1': 1,
};

function getBrowserFaceDetector(): BrowserFaceDetector | null {
  try {
    const win = window as unknown as {
      FaceDetector?: new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => BrowserFaceDetector;
    };
    if (typeof win.FaceDetector === 'function') {
      return new win.FaceDetector({ fastMode: true, maxDetectedFaces: 6 });
    }
  } catch {
    // Unsupported or blocked
  }
  return null;
}

function getWindowWidthNorm(
  videoWidth: number,
  videoHeight: number,
  targetAspectRatio: AspectRatioOption,
  isSplitPane: boolean
): number {
  if (targetAspectRatio === 'original' || videoWidth <= 0 || videoHeight <= 0) {
    return 1;
  }
  const canvasRatio = ASPECT_RATIO_NUMERIC[targetAspectRatio];
  const paneRatio = isSplitPane ? canvasRatio * 2 : canvasRatio;
  const sourceRatio = videoWidth / Math.max(1, videoHeight);
  if (sourceRatio <= paneRatio + 0.005) return 1;
  return clamp(paneRatio / sourceRatio, 0.05, 1);
}

/**
 * Matches exportPresets.ts cropFilter / buildSplitHalfFilter geometry exactly:
 *   cropLeft = clamp(focusRatio - windowWidthNorm / 2, 0, 1 - windowWidthNorm)
 * Returns a focusX (0..100) that keeps the speaking face fully inside with safe padding
 * and nudges crop seams away from any other detected face bounding box.
 */
function snapFocusXToFaceSafely(
  targetFace: FaceNormBox,
  allFaces: FaceNormBox[],
  windowWidthNorm: number,
  padRatio = 0.18,
  horizontalMarginPct = 10
): { focusX: number; seamAvoided: boolean } {
  if (windowWidthNorm >= 0.999) {
    return { focusX: 50, seamAvoided: false };
  }

  const maxLeft = 1 - windowWidthNorm;
  // Enforce a minimum 10% horizontal edge margin inside the active crop window so
  // speakers' faces, ears, and mics never crowd against either frame border.
  const edgeMarginNorm = Math.max(windowWidthNorm * (Math.max(10, horizontalMarginPct) / 100), 0.018);
  const pad = Math.max(edgeMarginNorm, targetFace.width * padRatio);
  const safeT0 = Math.max(0, targetFace.x0 - pad);
  const safeT1 = Math.min(1, targetFace.x1 + pad);

  let allowedMinLeft = clamp(safeT1 - windowWidthNorm, 0, maxLeft);
  let allowedMaxLeft = clamp(safeT0, 0, maxLeft);

  if (allowedMinLeft > allowedMaxLeft) {
    // Speaking face is wider than the padded crop window; center strictly on the face
    // while still honoring the horizontal safe margin on source borders.
    const centeredLeft = clamp(targetFace.centerX - windowWidthNorm / 2, 0, maxLeft);
    return {
      focusX: Math.round(
        clamp((centeredLeft + windowWidthNorm / 2) * 100, horizontalMarginPct, 100 - horizontalMarginPct)
      ),
      seamAvoided: false,
    };
  }

  const idealLeft = clamp(targetFace.centerX - windowWidthNorm / 2, allowedMinLeft, allowedMaxLeft);
  let chosenLeft = idealLeft;
  let seamAvoided = false;

  const otherFaces = allFaces.filter((f) => f !== targetFace);
  const seamSlicesFace = (left: number, f: FaceNormBox): boolean => {
    const right = left + windowWidthNorm;
    const fPad = Math.max(0.012, f.width * 0.12);
    const fx0 = Math.max(0, f.x0 - fPad);
    const fx1 = Math.min(1, f.x1 + fPad);
    const leftCuts = left > fx0 && left < fx1;
    const rightCuts = right > fx0 && right < fx1;
    return leftCuts || rightCuts;
  };

  if (otherFaces.some((f) => seamSlicesFace(chosenLeft, f))) {
    const candidates: number[] = [allowedMinLeft, allowedMaxLeft];
    for (const f of otherFaces) {
      const fPad = Math.max(0.012, f.width * 0.12);
      const fx0 = Math.max(0, f.x0 - fPad);
      const fx1 = Math.min(1, f.x1 + fPad);
      candidates.push(fx1, fx0 - 0.002);
      candidates.push(fx0 - windowWidthNorm - 0.002, fx1 - windowWidthNorm);
    }

    let bestDist = Infinity;
    for (const rawLeft of candidates) {
      const candLeft = clamp(rawLeft, allowedMinLeft, allowedMaxLeft);
      if (otherFaces.every((f) => !seamSlicesFace(candLeft, f))) {
        const dist = Math.abs(candLeft - idealLeft);
        if (dist < bestDist) {
          bestDist = dist;
          chosenLeft = candLeft;
          seamAvoided = true;
        }
      }
    }
  }

  return {
    focusX: Math.round(
      clamp((chosenLeft + windowWidthNorm / 2) * 100, horizontalMarginPct, 100 - horizontalMarginPct)
    ),
    seamAvoided,
  };
}

function seekVideoElement(video: HTMLVideoElement, targetSec: number, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('seeked', done);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(done, timeoutMs);
    video.addEventListener('seeked', done, { once: true });
    try {
      video.currentTime = Math.max(0, targetSec);
    } catch {
      done();
    }
  });
}

function waitForMetadata(video: HTMLVideoElement, timeoutMs = 6000): Promise<boolean> {
  if (video.readyState >= 1 && video.videoWidth > 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      video.removeEventListener('loadedmetadata', onLoad);
      video.removeEventListener('error', onErr);
      window.clearTimeout(timer);
      resolve(ok);
    };
    const onLoad = () => done(video.videoWidth > 0 && video.videoHeight > 0);
    const onErr = () => done(false);
    const timer = window.setTimeout(() => done(false), timeoutMs);
    video.addEventListener('loadedmetadata', onLoad, { once: true });
    video.addEventListener('error', onErr, { once: true });
  });
}

/**
 * Best-effort RMS speech energy envelope computed locally via Web Audio API.
 * Skips silently on remote/oversized sources so analysis never stalls.
 */
async function extractAudioEnergySampler(
  videoUrl: string,
  signal?: AbortSignal
): Promise<((timeSec: number, windowSec?: number) => number) | null> {
  if (!videoUrl || typeof AudioContext === 'undefined') return null;
  // Only decode local blob URLs to avoid CORS stalls or unexpected downloads.
  if (!videoUrl.startsWith('blob:')) return null;

  let ctx: AudioContext | null = null;
  try {
    const resp = await fetch(videoUrl, { signal });
    if (!resp.ok) return null;
    const contentLen = Number(resp.headers.get('content-length') ?? 0);
    if (contentLen > 60 * 1024 * 1024) return null;
    const buf = await resp.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > 60 * 1024 * 1024 || signal?.aborted) {
      return null;
    }

    ctx = new AudioContext();
    const decoded = await ctx.decodeAudioData(buf);
    const ch0 = decoded.getChannelData(0);
    const sr = decoded.sampleRate;
    if (ch0.length === 0 || sr <= 0) return null;

    // Precompute RMS in 50ms buckets for instant lookup.
    const bucketSize = Math.max(1, Math.floor(sr * 0.05));
    const bucketCount = Math.ceil(ch0.length / bucketSize);
    const rms = new Float32Array(bucketCount);
    let maxRms = 0.0001;
    for (let b = 0; b < bucketCount; b++) {
      const s = b * bucketSize;
      const e = Math.min(ch0.length, s + bucketSize);
      let sum = 0;
      for (let i = s; i < e; i++) {
        sum += ch0[i] * ch0[i];
      }
      const val = Math.sqrt(sum / Math.max(1, e - s));
      rms[b] = val;
      if (val > maxRms) maxRms = val;
    }

    return (timeSec: number, windowSec = 0.25) => {
      const startB = Math.max(0, Math.floor((timeSec - windowSec) / 0.05));
      const endB = Math.min(bucketCount - 1, Math.ceil((timeSec + windowSec) / 0.05));
      if (endB < startB) return 0;
      let total = 0;
      let count = 0;
      for (let b = startB; b <= endB; b++) {
        total += rms[b];
        count++;
      }
      return clamp(total / Math.max(1, count) / maxRms, 0, 1);
    };
  } catch {
    return null;
  } finally {
    if (ctx) {
      try {
        await ctx.close();
      } catch {
        // Ignore close error
      }
    }
  }
}

/**
 * Fallback peak-cluster detector for browsers without FaceDetector.
 * Explicitly separates distinct horizontal peaks (e.g., 2 speakers seated left & right)
 * instead of averaging into the empty space between them.
 */
function detectHorizontalSpeakerClusters(
  curr: Uint8ClampedArray,
  prev: Uint8ClampedArray | null,
  width: number,
  height: number
): { clusters: FaceNormBox[]; clusterMotion: number[] } {
  const bins = 24;
  const scoreBins = new Float64Array(bins);
  const motionBins = new Float64Array(bins);
  const yStart = Math.floor(height * 0.12);
  const yEnd = Math.floor(height * 0.72);

  for (let y = yStart; y < yEnd; y++) {
    const yNorm = y / height;
    const yWeight = yNorm >= 0.18 && yNorm <= 0.58 ? 1.5 : 0.7;
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      const idx = rowOffset + x * 4;
      const r = curr[idx];
      const g = curr[idx + 1];
      const b = curr[idx + 2];

      let diff = 0;
      if (prev) {
        diff =
          Math.abs(r - prev[idx]) +
          Math.abs(g - prev[idx + 1]) +
          Math.abs(b - prev[idx + 2]);
      }

      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const isSkin = r > g && g > b && r - b > 16 && r > 65 && luma > 45 && luma < 235;
      const motionVal = diff >= 14 ? diff : 0;
      const staticCue = !prev && isSkin ? 10 : isSkin ? 2.5 : 0;

      const score = (motionVal * (isSkin ? 1.6 : 0.9) + staticCue) * yWeight;
      if (score <= 0) continue;

      const bin = Math.min(bins - 1, Math.floor((x / width) * bins));
      scoreBins[bin] += score;
      motionBins[bin] += motionVal;
    }
  }

  // Smooth lightly (3-tap) so single edges don't create noisy micro-peaks.
  const smooth = new Float64Array(bins);
  let maxVal = 0;
  for (let i = 0; i < bins; i++) {
    smooth[i] =
      (scoreBins[i - 1] ?? 0) * 0.25 +
      scoreBins[i] * 0.5 +
      (scoreBins[i + 1] ?? 0) * 0.25;
    if (smooth[i] > maxVal) maxVal = smooth[i];
  }

  if (maxVal <= 0) {
    return { clusters: [], clusterMotion: [] };
  }

  // Extract distinct local peaks separated by at least 22% of frame width (~5 bins).
  const minPeakGapBins = 5;
  const candidateBins: Array<{ bin: number; val: number }> = [];
  for (let i = 0; i < bins; i++) {
    const val = smooth[i];
    if (val < maxVal * 0.34) continue;
    const leftVal = i > 0 ? smooth[i - 1] : 0;
    const rightVal = i < bins - 1 ? smooth[i + 1] : 0;
    if (val >= leftVal && val >= rightVal) {
      candidateBins.push({ bin: i, val });
    }
  }
  candidateBins.sort((a, b) => b.val - a.val);

  const selected: number[] = [];
  for (const cand of candidateBins) {
    if (selected.every((existing) => Math.abs(existing - cand.bin) >= minPeakGapBins)) {
      selected.push(cand.bin);
    }
    if (selected.length >= 2) break;
  }

  if (selected.length === 0) {
    return { clusters: [], clusterMotion: [] };
  }

  selected.sort((a, b) => a - b);
  const approxFaceWidth = 0.14;
  const clusters: FaceNormBox[] = [];
  const clusterMotion: number[] = [];

  for (const bin of selected) {
    const centerX = clamp((bin + 0.5) / bins, 0.08, 0.92);
    const x0 = clamp(centerX - approxFaceWidth / 2, 0, 1);
    const x1 = clamp(centerX + approxFaceWidth / 2, 0, 1);
    clusters.push({
      x0,
      x1,
      y0: 0.18,
      y1: 0.62,
      centerX,
      width: x1 - x0,
      area: (x1 - x0) * 0.44,
      isRealFace: false,
    });
    const mSum =
      (motionBins[bin - 1] ?? 0) +
      motionBins[bin] +
      (motionBins[bin + 1] ?? 0);
    clusterMotion.push(mSum / Math.max(1, (yEnd - yStart) * (width / bins) * 3));
  }

  return { clusters, clusterMotion };
}

function normalizeDetectedFaces(
  faces: DetectedFaceBox[],
  width: number,
  height: number
): FaceNormBox[] {
  const minDim = Math.min(width, height);
  return faces
    .map((face) => {
      const b = face.boundingBox;
      const x0 = clamp(b.x / width, 0, 1);
      const x1 = clamp((b.x + b.width) / width, 0, 1);
      const y0 = clamp(b.y / height, 0, 1);
      const y1 = clamp((b.y + b.height) / height, 0, 1);
      const w = x1 - x0;
      const h = y1 - y0;
      return {
        x0,
        x1,
        y0,
        y1,
        centerX: (x0 + x1) / 2,
        width: w,
        area: w * h,
        isRealFace: true,
        pxW: b.width,
        pxH: b.height,
      };
    })
    // Discard tiny background false positives.
    .filter((f) => f.pxW >= minDim * 0.06 && f.pxH >= minDim * 0.06 && f.width > 0.025)
    .sort((a, b) => a.centerX - b.centerX)
    .map(({ pxW: _w, pxH: _h, ...rest }) => rest);
}

/**
 * Scores each detected face/cluster using lower-face (mouth/chin) motion weighted by
 * optional audio speech energy, face size, and temporal hysteresis for the held speaker.
 */
function pickActiveSpeaker(
  faces: FaceNormBox[],
  curr: Uint8ClampedArray,
  prev: Uint8ClampedArray | null,
  width: number,
  height: number,
  audioEnergy: number,
  prevFocusX: number | null,
  windowWidthNorm: number,
  clusterMotionOverride?: number[]
): { focusX: number; energy: number; seamAvoided: boolean; face: FaceNormBox } | null {
  if (faces.length === 0) return null;

  let bestScore = -1;
  let bestFace = faces[0];
  let bestEnergy = 0;

  faces.forEach((face, idx) => {
    let mouthMotion = 0;
    if (clusterMotionOverride && clusterMotionOverride[idx] !== undefined) {
      mouthMotion = clusterMotionOverride[idx];
    } else if (prev) {
      const x0 = Math.max(0, Math.floor((face.x0 + face.width * 0.15) * width));
      const x1 = Math.min(width - 1, Math.ceil((face.x1 - face.width * 0.15) * width));
      const y0 = Math.max(0, Math.floor((face.y0 + (face.y1 - face.y0) * 0.48) * height));
      const y1 = Math.min(height - 1, Math.ceil((face.y0 + (face.y1 - face.y0) * 0.96) * height));
      let pixels = 0;
      let sum = 0;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const i = (y * width + x) * 4;
          sum +=
            Math.abs(curr[i] - prev[i]) +
            Math.abs(curr[i + 1] - prev[i + 1]) +
            Math.abs(curr[i + 2] - prev[i + 2]);
          pixels++;
        }
      }
      mouthMotion = pixels > 0 ? sum / pixels : 0;
    }

    // Weight mouth motion higher when audio confirms active speech is happening.
    const speechBoost = audioEnergy > 0.18 ? 1 + audioEnergy * 2.1 : 1.0;
    const sizeScore = Math.sqrt(Math.max(0.001, face.area)) * (face.isRealFace ? 9.5 : 4.0);
    let score = mouthMotion * 2.6 * speechBoost + sizeScore;

    // Temporal hysteresis: give the currently tracked speaker a stickiness bonus so brief
    // pauses or listener nods don't trigger rapid jumping.
    if (prevFocusX !== null && Math.abs(face.centerX * 100 - prevFocusX) <= 10) {
      score *= 1.22;
    }

    if (score > bestScore) {
      bestScore = score;
      bestFace = face;
      bestEnergy = mouthMotion + audioEnergy * 4;
    }
  });

  const snapped = snapFocusXToFaceSafely(bestFace, faces, windowWidthNorm);
  return {
    focusX: snapped.focusX,
    energy: bestEnergy,
    seamAvoided: snapped.seamAvoided,
    face: bestFace,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 50;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Computes a face-safe vertical crop offset (-100..100) for a given face bounding box
 * so top headroom is >= 15% and eyes/mouth are never sliced by the pane edge.
 */
function computeFaceSafeOffsetY(
  face: { y0: number; y1: number },
  zoom: number,
  headroomPct: number
): number {
  const safeZoom = clamp(zoom, 1, 1.35);
  const visH = Math.min(1, 1 / safeZoom);
  const slack = Math.max(0, 1 - visH);
  const headroomNorm = clamp(Math.max(15, headroomPct) / 100, 0.15, 0.28);
  const faceH = Math.max(0.08, face.y1 - face.y0);
  const eyeY = face.y0 + faceH * 0.35;
  const mouthY = face.y0 + faceH * 0.72;

  // Target crop top edge so face top sits >= headroomNorm inside the visible pane.
  let desiredTop = face.y0 - headroomNorm * visH;
  // Ensure eyes never get clipped at the top and mouth never gets clipped at the bottom.
  if (eyeY < desiredTop + 0.12 * visH) {
    desiredTop = eyeY - 0.12 * visH;
  }
  if (mouthY > desiredTop + 0.88 * visH) {
    desiredTop = mouthY - 0.88 * visH;
  }

  if (slack <= 0.005) {
    // At zoom=1.0 on full-height crop, apply subtle negative shift for headroom guidance
    // in Letterbox/Blur-Fit and Split vertical bias.
    if (face.y0 < headroomNorm) {
      return Math.round(clamp((face.y0 - headroomNorm) * 145, -24, 0));
    }
    if (mouthY > 0.84) {
      return Math.round(clamp((mouthY - 0.84) * 145, 0, 24));
    }
    return 0;
  }

  const clampedTop = clamp(desiredTop, 0, slack);
  return Math.round(clamp(((clampedTop / slack) * 2 - 1) * 100, -100, 100));
}

/**
 * Computes reliable Split (2-Person) left/right pane focusX positions from frames
 * that contain 2 strictly distinct, non-overlapping speakers. Returns detected=false
 * if only 1 speaker is reliably present.
 */
function computeTwoSpeakerSplit(
  samples: RawSample[],
  splitPaneWidthNorm: number,
  fallbackTop: number,
  fallbackBottom: number,
  headroomPct: number
): {
  topFocusX: number;
  bottomFocusX: number;
  topOffsetY: number;
  bottomOffsetY: number;
  detected: boolean;
  seamAvoidedCount: number;
} {
  const pairFrames = samples
    .map((s) => {
      if (s.faceBoxes.length < 2) return null;
      // When real faces are present, ignore non-face motion clusters so a hand/shoulder
      // never masquerades as a second speaker.
      const realFaces = s.faceBoxes.filter((f) => f.isRealFace);
      const pool = realFaces.length >= 2 ? realFaces : realFaces.length === 1 ? [] : s.faceBoxes;
      if (pool.length < 2) return null;

      const sorted = [...pool].sort((a, b) => a.centerX - b.centerX);
      const left = sorted[0];
      const right = sorted[sorted.length - 1];
      const centerGap = right.centerX - left.centerX;
      const nonOverlapping = left.x1 <= right.x0 + 0.04;
      if (centerGap < 0.24 || !nonOverlapping) return null;
      return { left, right };
    })
    .filter((p): p is { left: FaceNormBox; right: FaceNormBox } => p !== null);

  if (pairFrames.length < Math.max(3, Math.ceil(samples.length * 0.4))) {
    return {
      topFocusX: fallbackTop,
      bottomFocusX: fallbackBottom,
      topOffsetY: 0,
      bottomOffsetY: 0,
      detected: false,
      seamAvoidedCount: 0,
    };
  }

  const leftMedianBox: FaceNormBox = {
    x0: median(pairFrames.map((p) => p.left.x0)),
    x1: median(pairFrames.map((p) => p.left.x1)),
    y0: median(pairFrames.map((p) => p.left.y0)),
    y1: median(pairFrames.map((p) => p.left.y1)),
    centerX: median(pairFrames.map((p) => p.left.centerX)),
    width: median(pairFrames.map((p) => p.left.width)),
    area: median(pairFrames.map((p) => p.left.area)),
    isRealFace: pairFrames.some((p) => p.left.isRealFace),
  };

  const rightMedianBox: FaceNormBox = {
    x0: median(pairFrames.map((p) => p.right.x0)),
    x1: median(pairFrames.map((p) => p.right.x1)),
    y0: median(pairFrames.map((p) => p.right.y0)),
    y1: median(pairFrames.map((p) => p.right.y1)),
    centerX: median(pairFrames.map((p) => p.right.centerX)),
    width: median(pairFrames.map((p) => p.right.width)),
    area: median(pairFrames.map((p) => p.right.area)),
    isRealFace: pairFrames.some((p) => p.right.isRealFace),
  };

  const allTwo = [leftMedianBox, rightMedianBox];
  const topSnap = snapFocusXToFaceSafely(leftMedianBox, allTwo, splitPaneWidthNorm, 0.16);
  const bottomSnap = snapFocusXToFaceSafely(rightMedianBox, allTwo, splitPaneWidthNorm, 0.16);
  const topOffsetY = computeFaceSafeOffsetY(leftMedianBox, 1.04, headroomPct);
  const bottomOffsetY = computeFaceSafeOffsetY(rightMedianBox, 1.04, headroomPct);

  return {
    topFocusX: topSnap.focusX,
    bottomFocusX: bottomSnap.focusX,
    topOffsetY,
    bottomOffsetY,
    detected: true,
    seamAvoidedCount: (topSnap.seamAvoided ? 1 : 0) + (bottomSnap.seamAvoided ? 1 : 0),
  };
}

/**
 * Converts discrete speaker-snapped samples into clean FramingSegments.
 * CRITICAL: Never averages across two different speakers — each segment locks onto
 * the winning speaker's snapped median focusX with a hold window (hysteresis).
 */
function buildSmoothedSegments(
  samples: RawSample[],
  startSec: number,
  endSec: number,
  options: {
    defaultOffsetY: number;
    fallbackFocusX: number;
    topFocusX: number;
    bottomFocusX: number;
    minCutDurationSec: number;
    deadbandPct: number;
    headroomPct: number;
  }
): FramingSegment[] {
  const {
    defaultOffsetY,
    fallbackFocusX,
    topFocusX,
    bottomFocusX,
    minCutDurationSec,
    deadbandPct,
    headroomPct,
  } = options;

  const normalizeConfidence = (confs: number[]): number => {
    if (confs.length === 0) return 0.5;
    const med = median(confs);
    // Smooth mapping of motion+audio energy into readable 0.45..0.98 confidence
    return Number(clamp(0.45 + Math.min(0.53, med / 18), 0.35, 0.99).toFixed(2));
  };

  const safeFocus = (val: number) => clampCropFocusXWithSafeMargin(val);

  const makeSingle = (
    focusX: number,
    conf = 0.5,
    mode: 'crop' | 'blur-fit' = 'crop',
    isSceneCut = false
  ): FramingSegment[] => [
    {
      id: `reframe-1-${Date.now()}`,
      startSec: roundSeconds(startSec),
      endSec: roundSeconds(endSec),
      focusX: safeFocus(focusX),
      topFocusX,
      bottomFocusX,
      offsetY: defaultOffsetY,
      confidence: conf,
      ...(isSceneCut ? { isSceneCut: true } : {}),
      mode,
    },
  ];
  void headroomPct;

  if (samples.length < 2) {
    return makeSingle(
      samples[0]?.focusX ?? fallbackFocusX,
      normalizeConfidence(samples.map((s) => s.confidence)),
      samples[0]?.mode ?? 'crop',
      Boolean(samples[0]?.isSceneCut)
    );
  }

  // 3-sample median filter removes single-frame flashes/gestures WITHOUT smearing across
  // hard scene cuts or creating midpoints between two different shots.
  const filtered = samples.map((s, idx) => {
    if (s.isSceneCut || samples[idx + 1]?.isSceneCut) {
      return { ...s, focusX: safeFocus(s.focusX) };
    }
    const prevSameShot = idx > 0 && !s.isSceneCut ? samples[idx - 1] : s;
    const nextSameShot =
      idx < samples.length - 1 && !samples[idx + 1].isSceneCut ? samples[idx + 1] : s;
    const vals = [prevSameShot.focusX, s.focusX, nextSameShot.focusX].sort((a, b) => a - b);
    return { ...s, focusX: safeFocus(vals[1]) };
  });

  const segments: FramingSegment[] = [];
  let segStart = startSec;
  let segMode: 'crop' | 'blur-fit' = filtered[0].mode;
  let segIsSceneCut = filtered[0].isSceneCut;
  let heldValues: number[] = [filtered[0].focusX];
  let heldConfs: number[] = [filtered[0].confidence];
  let currentAnchor = filtered[0].focusX;
  let segIdx = 1;
  const sameSpeakerTol = Math.min(8, Math.max(4, deadbandPct * 0.6));

  for (let i = 1; i < filtered.length; i++) {
    const s = filtered[i];
    const elapsed = s.timeSec - segStart;
    const drift = Math.abs(s.focusX - currentAnchor);
    const modeChanged = s.mode !== segMode;

    if (s.isSceneCut) {
      // Always break and reset interpolation immediately on a hard scene cut.
      segments.push({
        id: `reframe-${segIdx++}-${Date.now()}`,
        startSec: roundSeconds(segStart),
        endSec: roundSeconds(s.timeSec),
        focusX: safeFocus(median(heldValues)),
        topFocusX,
        bottomFocusX,
        offsetY: defaultOffsetY,
        confidence: normalizeConfidence(heldConfs),
        detectedSpeakerCount: 1,
        splitForced: false,
        ...(segIsSceneCut ? { isSceneCut: true } : {}),
        ...(segMode === 'blur-fit' ? { cinemaVignette: true } : {}),
        mode: segMode,
      });
      segStart = s.timeSec;
      segMode = s.mode;
      segIsSceneCut = true;
      heldValues = [s.focusX];
      heldConfs = [s.confidence];
      currentAnchor = s.focusX;
      continue;
    }

    if (modeChanged && elapsed >= 0.35) {
      segments.push({
        id: `reframe-${segIdx++}-${Date.now()}`,
        startSec: roundSeconds(segStart),
        endSec: roundSeconds(s.timeSec),
        focusX: safeFocus(median(heldValues)),
        topFocusX,
        bottomFocusX,
        offsetY: defaultOffsetY,
        confidence: normalizeConfidence(heldConfs),
        detectedSpeakerCount: 1,
        splitForced: false,
        ...(segIsSceneCut ? { isSceneCut: true } : {}),
        ...(segMode === 'blur-fit' ? { cinemaVignette: true } : {}),
        mode: segMode,
      });
      segStart = s.timeSec;
      segMode = s.mode;
      segIsSceneCut = false;
      heldValues = [s.focusX];
      heldConfs = [s.confidence];
      currentAnchor = s.focusX;
      continue;
    }

    if (
      elapsed >= minCutDurationSec &&
      drift >= deadbandPct &&
      endSec - s.timeSec >= minCutDurationSec * 0.75
    ) {
      // Hold hysteresis: confirm the switch persists into the next sample (no flash-cut).
      const next = filtered[i + 1];
      const persists =
        !next || next.isSceneCut || Math.abs(next.focusX - currentAnchor) >= deadbandPct * 0.7;
      if (persists) {
        segments.push({
          id: `reframe-${segIdx++}-${Date.now()}`,
          startSec: roundSeconds(segStart),
          endSec: roundSeconds(s.timeSec),
          focusX: safeFocus(median(heldValues)),
          topFocusX,
          bottomFocusX,
          offsetY: defaultOffsetY,
          confidence: normalizeConfidence(heldConfs),
          detectedSpeakerCount: 1,
          splitForced: false,
          ...(segIsSceneCut ? { isSceneCut: true } : {}),
          ...(segMode === 'blur-fit' ? { cinemaVignette: true } : {}),
          mode: segMode,
        });
        segStart = s.timeSec;
        segMode = s.mode;
        segIsSceneCut = false;
        heldValues = [s.focusX];
        heldConfs = [s.confidence];
        currentAnchor = s.focusX;
        continue;
      }
    }

    // ONLY track slight head drift from the SAME high-confidence speaker.
    if (!s.isLowConfidence && drift <= sameSpeakerTol) {
      heldValues.push(s.focusX);
      heldConfs.push(s.confidence);
      currentAnchor = median(heldValues);
    }
  }

  segments.push({
    id: `reframe-${segIdx}-${Date.now()}`,
    startSec: roundSeconds(segStart),
    endSec: roundSeconds(endSec),
    focusX: safeFocus(median(heldValues)),
    topFocusX,
    bottomFocusX,
    offsetY: defaultOffsetY,
    confidence: normalizeConfidence(heldConfs),
    detectedSpeakerCount: 1,
    splitForced: false,
    ...(segIsSceneCut ? { isSceneCut: true } : {}),
    ...(segMode === 'blur-fit' ? { cinemaVignette: true } : {}),
    mode: segMode,
  });

  if (segments.length > 0) {
    segments[0].startSec = roundSeconds(startSec);
    segments[segments.length - 1].endSec = roundSeconds(endSec);
  }
  return segments;
}

/**
 * Browser-side active-speaker 9:16 reframing analyzer.
 * - Snaps crop focus X strictly to the winning speaker's face center with safe padding
 *   and avoids splitting across any detected face bounding box.
 * - Combines mouth-region motion, optional local audio RMS speech energy, face size,
 *   and temporal hysteresis hold windows.
 * - In Split (2-Person) mode, places each speaker inside their own pane — or automatically
 *   falls back to single-speaker Smart Focus Crop when fewer than 2 distinct speakers exist.
 */
export async function analyzeActiveSpeakerFraming(
  options: ActiveSpeakerReframeOptions
): Promise<ActiveSpeakerReframeResult> {
  const {
    videoUrl,
    startSec,
    endSec,
    defaultOffsetY = 0,
    fallbackFocusX = 50,
    topFocusX = 25,
    bottomFocusX = 75,
    preferredMode = 'crop',
    targetAspectRatio = '9:16',
    minCutDurationSec = 1.8,
    deadbandPct = 11,
    maxSamples = 48,
    headroomPct = 16,
    lowConfidenceFallback = 'hold',
    signal,
    onProgress,
  } = options;
  const safeHeadroomPct = Math.max(15, headroomPct);
  const safeMinHoldSec = clampSpeakerHoldSec(minCutDurationSec);

  const duration = Math.max(0.5, endSec - startSec);
  const sampleCount = Math.max(3, Math.min(maxSamples, Math.round(duration * 2)));
  const stepSec = duration / sampleCount;

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.src = videoUrl;

  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 180;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const detector = getBrowserFaceDetector();
  let usedFaceDetector = false;

  try {
    onProgress?.(4, 'Loading video frames & audio envelope...');
    const [ready, audioSampler] = await Promise.all([
      waitForMetadata(video),
      extractAudioEnergySampler(videoUrl, signal),
    ]);
    if (!ready || !ctx) {
      throw new Error('Could not read video frames for active-speaker analysis.');
    }

    const aspect = video.videoWidth / Math.max(1, video.videoHeight);
    // Use 320px width for reliable 2-person face bounding box detection.
    canvas.width = 320;
    canvas.height = Math.max(120, Math.min(360, Math.round(320 / aspect)));

    const cropWidthNorm = getWindowWidthNorm(
      video.videoWidth,
      video.videoHeight,
      targetAspectRatio,
      false
    );
    const splitPaneWidthNorm = getWindowWidthNorm(
      video.videoWidth,
      video.videoHeight,
      targetAspectRatio,
      true
    );

    const samples: RawSample[] = [];
    let prevPixels: Uint8ClampedArray | null = null;
    let prevSampleTimeSec: number | null = null;
    let prevFocusX: number | null = null;
    let lastValidFaceFocusX: number | null = null;
    let lowConfStartSec: number | null = null;
    let seamAvoidedCount = 0;

    try {
      for (let i = 0; i < sampleCount; i++) {
        if (signal?.aborted) {
          throw new DOMException('Auto-reframe canceled', 'AbortError');
        }

        let targetTime = Math.min(endSec - 0.05, startSec + (i + 0.35) * stepSec);
        await seekVideoElement(video, targetTime);

        try {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        } catch {
          continue;
        }

        let curr: Uint8ClampedArray = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const frameDiff = computeMeanFrameDiff(curr, prevPixels, canvas.width, canvas.height);
        const isSceneCut = prevPixels !== null && frameDiff >= SCENE_CUT_DIFF_THRESHOLD;
        if (isSceneCut && prevPixels !== null && prevSampleTimeSec !== null) {
          // Refine the exact camera cut boundary to within ~0.06s so FFmpeg snaps
          // immediately on the cut frame without sliding or leaving an edge sliver.
          const refined = await refineSceneCutTimeSec(
            video,
            ctx,
            canvas.width,
            canvas.height,
            prevSampleTimeSec,
            targetTime,
            prevPixels
          );
          targetTime = refined.cutTimeSec;
          curr = refined.postCutPixels;
          // Reset tracker hysteresis completely across hard scene cuts.
          prevFocusX = null;
          lastValidFaceFocusX = null;
          lowConfStartSec = null;
        }

        const audioEnergy = audioSampler ? audioSampler(targetTime, 0.25) : 0;

        let candidateFaces: FaceNormBox[] = [];
        let clusterMotionOverride: number[] | undefined;

        if (detector) {
          try {
            const rawFaces = await detector.detect(canvas);
            const normalized = normalizeDetectedFaces(rawFaces, canvas.width, canvas.height);
            if (normalized.length > 0) {
              candidateFaces = normalized;
              usedFaceDetector = true;
            }
          } catch {
            // Ignore detector error and use cluster peak fallback
          }
        }

        if (candidateFaces.length === 0) {
          const fallback = detectHorizontalSpeakerClusters(
            curr,
            isSceneCut ? null : prevPixels,
            canvas.width,
            canvas.height
          );
          candidateFaces = fallback.clusters;
          clusterMotionOverride = fallback.clusterMotion;
        }

        const hasRealFace = candidateFaces.some((f) => f.isRealFace);
        const picked = pickActiveSpeaker(
          candidateFaces,
          curr,
          isSceneCut ? null : prevPixels,
          canvas.width,
          canvas.height,
          audioEnergy,
          prevFocusX,
          cropWidthNorm,
          clusterMotionOverride
        );

        const isReliableDetection = Boolean(
          picked &&
            (hasRealFace || (!usedFaceDetector && picked.energy >= 2.2))
        );

        if (isReliableDetection && picked) {
          const safeX = clampCropFocusXWithSafeMargin(picked.focusX);
          if (picked.seamAvoided) seamAvoidedCount++;
          prevFocusX = safeX;
          if (hasRealFace || lastValidFaceFocusX === null) {
            lastValidFaceFocusX = safeX;
          }
          lowConfStartSec = null;
          samples.push({
            timeSec: roundSeconds(targetTime),
            focusX: safeX,
            confidence: picked.energy,
            audioEnergy,
            faceBoxes: candidateFaces,
            seamAvoided: picked.seamAvoided,
            isSceneCut,
            isLowConfidence: false,
            mode: 'crop',
          });
        } else {
          // Face confidence dropped / speaker temporarily lost: hold the last valid face-safe crop
          // (never drift onto a shoulder), or widen to blur-fit if configured and prolonged.
          if (lowConfStartSec === null) {
            lowConfStartSec = targetTime;
          }
          const lostDur = targetTime - lowConfStartSec;
          const useBlurFit =
            lowConfidenceFallback === 'blur-fit' && lostDur >= BLUR_FIT_DROP_DURATION_SEC;
          const holdX = clampCropFocusXWithSafeMargin(
            lastValidFaceFocusX ?? prevFocusX ?? fallbackFocusX
          );
          samples.push({
            timeSec: roundSeconds(targetTime),
            focusX: holdX,
            confidence: 0,
            audioEnergy,
            faceBoxes: [],
            seamAvoided: false,
            isSceneCut,
            isLowConfidence: true,
            mode: useBlurFit ? 'blur-fit' : 'crop',
          });
        }

        prevPixels = new Uint8ClampedArray(curr);
        prevSampleTimeSec = targetTime;
        const pct = Math.min(96, Math.round(8 + ((i + 1) / sampleCount) * 88));
        onProgress?.(pct, `Tracking speaker (${i + 1}/${sampleCount})...`);
      }
    } finally {
      prevPixels = null;
      prevSampleTimeSec = null;
    }

    if (signal?.aborted) {
      throw new DOMException('Auto-reframe canceled', 'AbortError');
    }

    // Initialize frame 0 from the first confident face detection in the segment (no cold start from center/0).
    // Prefer the opening shot before any scene cut; only scan past an opening cut if the intro had zero faces.
    let openingFirstCutIdx = samples.findIndex((s, idx) => idx > 0 && s.isSceneCut);
    if (openingFirstCutIdx < 0) openingFirstCutIdx = samples.length;

    const findConfidentFaceIdx = (endIdx: number): number => {
      const realIdx = samples.findIndex(
        (s, idx) => idx < endIdx && !s.isLowConfidence && s.faceBoxes.some((f) => f.isRealFace)
      );
      if (realIdx >= 0) return realIdx;
      return samples.findIndex(
        (s, idx) => idx < endIdx && !s.isLowConfidence && s.faceBoxes.length > 0
      );
    };

    let firstValidFaceIdx = findConfidentFaceIdx(openingFirstCutIdx);
    if (firstValidFaceIdx < 0 && openingFirstCutIdx < samples.length) {
      firstValidFaceIdx = findConfidentFaceIdx(samples.length);
    }

    let openingFaceOffsetY: number | null = null;
    if (firstValidFaceIdx >= 0) {
      const firstValid = samples[firstValidFaceIdx];
      const realBoxes = firstValid.faceBoxes.filter((f) => f.isRealFace);
      const pool = realBoxes.length > 0 ? realBoxes : firstValid.faceBoxes;
      const primaryBox = [...pool].sort((a, b) => b.area - a.area)[0];
      if (primaryBox) {
        openingFaceOffsetY = computeFaceSafeOffsetY(primaryBox, 1, safeHeadroomPct);
      }

      if (firstValidFaceIdx > 0) {
        const fillLimit = Math.min(firstValidFaceIdx, openingFirstCutIdx);
        for (let k = 0; k < fillLimit; k++) {
          samples[k] = {
            ...samples[k],
            focusX: firstValid.focusX,
            mode: 'crop',
            isLowConfidence: false,
          };
        }
      }
    }

    const splitResult = computeTwoSpeakerSplit(
      samples,
      splitPaneWidthNorm,
      topFocusX,
      bottomFocusX,
      safeHeadroomPct
    );
    seamAvoidedCount += splitResult.seamAvoidedCount;

    const anyFacesDetected = samples.some((s) => s.faceBoxes.length > 0);
    const detectedSpeakerCount = splitResult.detected ? 2 : anyFacesDetected ? 1 : 0;

    // Face-safe headroom guard (>=15% top headroom, never clipping eyes/mouth).
    const allFaceBoxes = samples.flatMap((s) => s.faceBoxes);
    const medianFace =
      allFaceBoxes.length > 0
        ? {
            y0: median(allFaceBoxes.map((f) => f.y0)),
            y1: median(allFaceBoxes.map((f) => f.y1)),
          }
        : { y0: 0.2, y1: 0.6 };
    const autoSafeOffsetY = computeFaceSafeOffsetY(medianFace, 1, safeHeadroomPct);
    const recommendedOffsetY = defaultOffsetY !== 0 ? defaultOffsetY : autoSafeOffsetY;

    // Representative speaker boxes for live overlay confidence tags.
    const bestSample = [...samples].sort((a, b) => b.faceBoxes.length - a.faceBoxes.length || b.confidence - a.confidence)[0];
    const detectedFaces: DetectedSpeakerBox[] = (bestSample?.faceBoxes ?? []).map((f) => ({
      x0: f.x0,
      x1: f.x1,
      y0: f.y0,
      y1: f.y1,
      centerX: f.centerX,
      confidence: Number(clamp(f.isRealFace ? 0.88 : 0.62, 0.4, 0.98).toFixed(2)),
      isRealFace: f.isRealFace,
    }));

    const method: ActiveSpeakerReframeResult['method'] = usedFaceDetector
      ? audioSampler
        ? 'face-audio'
        : 'face-motion'
      : 'motion';

    if (preferredMode === 'split' && splitResult.detected) {
      const splitSeg: FramingSegment = {
        id: `reframe-split-${Date.now()}`,
        startSec: roundSeconds(startSec),
        endSec: roundSeconds(endSec),
        focusX: Math.round(clamp(samples[0]?.focusX ?? fallbackFocusX, 0, 100)),
        topFocusX: splitResult.topFocusX,
        bottomFocusX: splitResult.bottomFocusX,
        offsetY: recommendedOffsetY,
        topOffsetY: splitResult.topOffsetY,
        bottomOffsetY: splitResult.bottomOffsetY,
        topZoom: 1.04,
        bottomZoom: 1.04,
        splitDivider: true,
        splitGapPx: 4,
        confidence: usedFaceDetector ? 0.92 : 0.7,
        detectedSpeakerCount: 2,
        splitForced: false,
        mode: 'split',
      };
      onProgress?.(
        100,
        `Placed 2 speakers in Split panes (${splitResult.topFocusX}% / ${splitResult.bottomFocusX}%)`
      );
      return {
        segments: [splitSeg],
        method,
        effectiveMode: 'split',
        fallbackFromSplit: false,
        twoSpeakerDetected: true,
        splitTopFocusX: splitResult.topFocusX,
        splitBottomFocusX: splitResult.bottomFocusX,
        usedAudioEnergy: Boolean(audioSampler),
        samplesAnalyzed: samples.length,
        seamAvoidedCount,
        recommendedOffsetY,
        detectedSpeakerCount,
        detectedFaces,
      };
    }

    const segments = buildSmoothedSegments(samples, startSec, endSec, {
      defaultOffsetY: recommendedOffsetY,
      fallbackFocusX,
      topFocusX: splitResult.topFocusX,
      bottomFocusX: splitResult.bottomFocusX,
      minCutDurationSec: safeMinHoldSec,
      deadbandPct,
      headroomPct: safeHeadroomPct,
    }).map((seg, idx) => ({
      ...seg,
      ...(idx === 0 && defaultOffsetY === 0 && openingFaceOffsetY !== null
        ? { offsetY: openingFaceOffsetY }
        : {}),
      detectedSpeakerCount,
      splitForced: false,
    }));

    const fallbackFromSplit = preferredMode === 'split' && !splitResult.detected;
    onProgress?.(
      100,
      fallbackFromSplit
        ? `Strict Split gate: ${detectedSpeakerCount} speaker detected — switched to Smart Focus (${segments.length} cut(s))`
        : `Created ${segments.length} speaker cut(s)`
    );

    return {
      segments,
      method,
      effectiveMode: 'crop',
      fallbackFromSplit,
      twoSpeakerDetected: splitResult.detected,
      splitTopFocusX: splitResult.topFocusX,
      splitBottomFocusX: splitResult.bottomFocusX,
      usedAudioEnergy: Boolean(audioSampler),
      samplesAnalyzed: samples.length,
      seamAvoidedCount,
      recommendedOffsetY,
      detectedSpeakerCount,
      detectedFaces,
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}
