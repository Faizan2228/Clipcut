import { roundSeconds } from './time';

export type IntroFrameFlag = 'dark' | 'flat' | 'glitch' | 'static';

export interface IntroFrameAnalysis {
  hasBadIntro: boolean;
  suggestedStartSec: number;
  trimmedSec: number;
  flags: IntroFrameFlag[];
  reason: string;
  samplesChecked: number;
}

export interface DetectBadIntroOptions {
  videoUrl: string;
  startSec: number;
  endSec: number;
  scanWindowSec?: number;
  stepSec?: number;
  signal?: AbortSignal;
}

function waitForMetadata(video: HTMLVideoElement, timeoutMs = 4500): Promise<boolean> {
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

function seekVideo(video: HTMLVideoElement, targetSec: number, timeoutMs = 2500): Promise<void> {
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

interface FrameStats {
  timeSec: number;
  meanLuma: number;
  stdLuma: number;
  darkRatio: number;
  chromaGlitchRatio: number;
  diffFromPrev: number | null;
  flags: IntroFrameFlag[];
}

function computeFrameStats(
  curr: Uint8ClampedArray,
  prev: Uint8ClampedArray | null,
  timeSec: number
): FrameStats {
  const pixelCount = Math.max(1, curr.length / 4);
  let sumLuma = 0;
  let sumSq = 0;
  let darkCount = 0;
  let glitchCount = 0;
  let diffSum = 0;

  for (let i = 0; i < curr.length; i += 4) {
    const r = curr[i];
    const g = curr[i + 1];
    const b = curr[i + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    sumLuma += luma;
    sumSq += luma * luma;
    if (luma < 22) darkCount++;

    // Detect severe magenta/neon-green macroblock corruption spikes.
    const greenSpike = g > 205 && r < 45 && b < 45;
    const magentaSpike = r > 205 && b > 205 && g < 45;
    if (greenSpike || magentaSpike) glitchCount++;

    if (prev) {
      diffSum +=
        (Math.abs(r - prev[i]) +
          Math.abs(g - prev[i + 1]) +
          Math.abs(b - prev[i + 2])) /
        3;
    }
  }

  const meanLuma = sumLuma / pixelCount;
  const variance = Math.max(0, sumSq / pixelCount - meanLuma * meanLuma);
  const stdLuma = Math.sqrt(variance);
  const darkRatio = darkCount / pixelCount;
  const chromaGlitchRatio = glitchCount / pixelCount;
  const diffFromPrev = prev ? diffSum / pixelCount : null;

  const flags: IntroFrameFlag[] = [];
  if (meanLuma < 16 || darkRatio > 0.9) flags.push('dark');
  if (stdLuma < 4.5 && darkRatio <= 0.9) flags.push('flat');
  if (chromaGlitchRatio > 0.35 || (diffFromPrev !== null && diffFromPrev > 62)) {
    flags.push('glitch');
  }
  if (diffFromPrev !== null && diffFromPrev < 1.1 && !flags.includes('dark') && !flags.includes('flat')) {
    flags.push('static');
  }

  return {
    timeSec,
    meanLuma,
    stdLuma,
    darkRatio,
    chromaGlitchRatio,
    diffFromPrev,
    flags,
  };
}

/**
 * Scans the opening ~2 seconds of a clip locally to flag near-black, flat/corrupted,
 * glitch, or static opening frames and suggest a clean trimmed startSec.
 */
export async function detectBadIntroFrames(
  options: DetectBadIntroOptions
): Promise<IntroFrameAnalysis> {
  const {
    videoUrl,
    startSec,
    endSec,
    scanWindowSec = 2.0,
    stepSec = 0.16,
    signal,
  } = options;

  const clipDur = Math.max(0, endSec - startSec);
  const maxTrim = Math.min(scanWindowSec, Math.max(0, clipDur - 0.8));
  if (!videoUrl || maxTrim < 0.2) {
    return {
      hasBadIntro: false,
      suggestedStartSec: roundSeconds(startSec),
      trimmedSec: 0,
      flags: [],
      reason: 'Clip is too short to scan intro frames.',
      samplesChecked: 0,
    };
  }

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.src = videoUrl;

  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 54;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  try {
    const ready = await waitForMetadata(video);
    if (!ready || !ctx || signal?.aborted) {
      return {
        hasBadIntro: false,
        suggestedStartSec: roundSeconds(startSec),
        trimmedSec: 0,
        flags: [],
        reason: 'Could not inspect opening frames.',
        samplesChecked: 0,
      };
    }

    const stats: FrameStats[] = [];
    let prevPixels: Uint8ClampedArray | null = null;
    const count = Math.min(14, Math.max(3, Math.floor(maxTrim / stepSec) + 1));

    for (let i = 0; i < count; i++) {
      if (signal?.aborted) {
        return {
          hasBadIntro: false,
          suggestedStartSec: roundSeconds(startSec),
          trimmedSec: 0,
          flags: [],
          reason: 'Intro scan canceled.',
          samplesChecked: stats.length,
        };
      }
      const t = startSec + i * stepSec;
      await seekVideo(video, t);
      try {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const curr = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        stats.push(computeFrameStats(curr, prevPixels, t));
        prevPixels = new Uint8ClampedArray(curr);
      } catch {
        break;
      }
    }

    if (stats.length < 2) {
      return {
        hasBadIntro: false,
        suggestedStartSec: roundSeconds(startSec),
        trimmedSec: 0,
        flags: [],
        reason: 'No opening frames could be sampled.',
        samplesChecked: stats.length,
      };
    }

    // Only flag a dead/static run if the opening frame itself is dark/flat/glitch OR
    // at least 2 consecutive opening transitions are frozen before live motion starts.
    const opening = stats[0];
    const openingBad =
      opening.flags.includes('dark') ||
      opening.flags.includes('flat') ||
      opening.flags.includes('glitch');

    let staticRun = 0;
    for (let i = 1; i < stats.length; i++) {
      if (stats[i].flags.includes('static')) staticRun++;
      else break;
    }

    const hasBadStart = openingBad || staticRun >= 2;
    if (!hasBadStart) {
      // Also catch a single glitch flash within the first 0.5s.
      const earlyGlitchIdx = stats.findIndex(
        (s, idx) => idx > 0 && s.timeSec - startSec <= 0.5 && s.flags.includes('glitch')
      );
      if (earlyGlitchIdx < 0) {
        return {
          hasBadIntro: false,
          suggestedStartSec: roundSeconds(startSec),
          trimmedSec: 0,
          flags: [],
          reason: 'Opening frames look clean.',
          samplesChecked: stats.length,
        };
      }
      const cleanAfterGlitch = stats[Math.min(stats.length - 1, earlyGlitchIdx + 1)];
      const trimmedSec = roundSeconds(Math.max(0.16, cleanAfterGlitch.timeSec - startSec));
      return {
        hasBadIntro: true,
        suggestedStartSec: roundSeconds(startSec + trimmedSec),
        trimmedSec,
        flags: ['glitch'],
        reason: `Glitch spike near ${trimmedSec.toFixed(2)}s`,
        samplesChecked: stats.length,
      };
    }

    const collectedFlags = new Set<IntroFrameFlag>();
    let firstCleanIdx = -1;

    for (let i = 0; i < stats.length; i++) {
      const f = stats[i].flags;
      const isBad =
        f.includes('dark') ||
        f.includes('flat') ||
        f.includes('glitch') ||
        (staticRun >= 2 && i <= staticRun);
      if (isBad) {
        f.forEach((flag) => collectedFlags.add(flag));
      } else {
        firstCleanIdx = i;
        break;
      }
    }

    if (firstCleanIdx <= 0) {
      // Entire 2s window looks dark/flat/static; offer a conservative 0.5s trim option
      // without falsely claiming a clean frame exists inside the scan window.
      const flags = Array.from(collectedFlags);
      return {
        hasBadIntro: flags.length > 0,
        suggestedStartSec: roundSeconds(startSec + Math.min(0.5, maxTrim)),
        trimmedSec: roundSeconds(Math.min(0.5, maxTrim)),
        flags,
        reason: `Opening stays ${flags.join('/')} across first ${maxTrim.toFixed(1)}s`,
        samplesChecked: stats.length,
      };
    }

    const trimmedSec = roundSeconds(stats[firstCleanIdx].timeSec - startSec);
    const flags = Array.from(collectedFlags);
    const labelMap: Record<IntroFrameFlag, string> = {
      dark: 'dark',
      flat: 'flat/blank',
      glitch: 'glitch',
      static: 'static',
    };
    const label = flags.map((f) => labelMap[f]).join(' + ');

    return {
      hasBadIntro: trimmedSec >= 0.14,
      suggestedStartSec: roundSeconds(startSec + trimmedSec),
      trimmedSec,
      flags,
      reason: `Detected ${label} intro (${trimmedSec.toFixed(2)}s)`,
      samplesChecked: stats.length,
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}
