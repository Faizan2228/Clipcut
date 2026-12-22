import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import {
  buildSafeRevisionOutputKey,
  resolveOutputDimensions,
  ShotPlanLayout,
  synthesizeShotPlanFromManifest,
  ValidatedClipManifest,
  ValidatedShotPlan,
  ValidatedShotPlanEntry,
  validateSafeObjectKey,
} from './manifest.js';
import {
  downloadObjectToFile,
  presignDownloadUrl,
  purgeSupersededRevisionObjects,
  uploadFileToObject,
} from './s3.js';
import { analyzeShotIntelligence } from './shotIntelligence.js';
import { sendSignedWebhook } from './webhook.js';
import type { StoredJobRecord } from './api.js';

const RENDER_QUEUE_NAME = 'clipcut-renders';
const REDIS_URL = process.env.REDIS_URL?.trim() || 'redis://127.0.0.1:6379';
const FFMPEG_PATH = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
const WORKER_CONCURRENCY = Math.max(1, Math.min(8, Number(process.env.WORKER_CONCURRENCY) || 1));
const JOB_TTL_SECONDS = Math.max(3600, (Number(process.env.ARTIFACT_TTL_HOURS) || 24) * 3600);

const redis = new IORedis(REDIS_URL, { maxRetriesPerRequest: null });

interface RenderJobData {
  jobId: string;
  sourceKey: string;
  manifest: ValidatedClipManifest;
  shotPlan?: ValidatedShotPlan;
  keepOverride?: boolean;
}

async function updateJob(jobId: string, patch: Partial<StoredJobRecord>): Promise<StoredJobRecord> {
  const key = `clipcut:job:${jobId}`;
  const raw = await redis.get(key);
  const base: StoredJobRecord = raw
    ? (JSON.parse(raw) as StoredJobRecord)
    : {
        id: jobId,
        stage: 'queued',
        progress: 0,
        sourceKey: '',
        updatedAt: new Date().toISOString(),
      };
  const next: StoredJobRecord = {
    ...base,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  await redis.set(key, JSON.stringify(next), 'EX', JOB_TTL_SECONDS);
  return next;
}

function formatAssTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const totalCs = Math.round(clamped * 100);
  const h = Math.floor(totalCs / 360000);
  const m = Math.floor((totalCs % 360000) / 6000);
  const s = Math.floor((totalCs % 6000) / 100);
  const cs = totalCs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function escapeAssText(text: string): string {
  return text.replace(/[{}\\]/g, '').replace(/\r?\n/g, '\\N');
}

const SPEAKER_ASS_COLORS = [
  '&H00FFE066', // Warm amber-gold (Host)
  '&H00FFCC66', // Sky-gold accent fallback
  '&H0099F6E4', // Mint teal (Speaker 3)
  '&H00F9A8D4', // Soft rose (Speaker 4)
];

const SPEAKER_ASS_PRIMARY = [
  '&H0038BDF8', // Sky blue (ASS BGR)
  '&H004ADE80', // Emerald green (ASS BGR)
  '&H0000D7FF', // Amber gold (ASS BGR)
  '&H00C084FC', // Violet (ASS BGR)
];

function computeSafeZoneMarginV(
  yPosition: string | undefined,
  safeZone: ValidatedClipManifest['framing']['safeZone'],
  height: number
): number {
  if (yPosition === 'top') {
    return Math.round(height * (safeZone === 'off' ? 0.08 : 0.14));
  }
  if (yPosition === 'center') return 0;
  if (yPosition === 'below-video') {
    const base = safeZone === 'tiktok' ? 0.24 : safeZone === 'reels' ? 0.22 : safeZone === 'shorts' ? 0.21 : 0.14;
    return Math.round(height * base);
  }
  const bottomBase =
    safeZone === 'tiktok' ? 0.2 : safeZone === 'reels' ? 0.18 : safeZone === 'shorts' ? 0.17 : 0.09;
  return Math.round(height * bottomBase);
}

/**
 * Generates an ASS subtitle file honoring word-level timestamps ({\kf} karaoke tags),
 * speaker color-coding, pill backdrop, word emphasis, and Reels/Shorts/TikTok safe-zone margins.
 */
function buildAssFromManifest(
  manifest: ValidatedClipManifest,
  width: number,
  height: number
): string {
  const style = manifest.captionStyle;
  const scale = style?.fontSizeScale ?? 1;
  const fontSize = Math.round(Math.max(24, Math.min(72, Math.min(width, height) * 0.046 * scale)));
  const isKaraoke = style?.preset === 'karaoke' || style?.preset === 'highlight-word';
  const usePill = Boolean(style?.pillBackdrop || style?.preset === 'clean-box' || style?.preset === 'lower-third');
  const useSpeakerColor = Boolean(style?.speakerColorCoding);
  const useWordEmphasis = Boolean(style?.wordEmphasis);
  const borderStyle = usePill ? 3 : 1;
  const outline = usePill ? 8 : 3;
  const shadow = usePill ? 0 : 1;
  const fontName =
    style?.fontFamily === 'georgia'
      ? 'Georgia'
      : style?.fontFamily === 'mono'
        ? 'DejaVu Sans Mono'
        : style?.fontFamily === 'poppins'
          ? 'Poppins'
          : 'Inter';
  const alignment =
    style?.yPosition === 'top' ? 8 : style?.yPosition === 'center' ? 5 : 2;
  const marginV = computeSafeZoneMarginV(style?.yPosition, manifest.framing.safeZone, height);
  const marginLR = manifest.framing.safeZone === 'off' ? 48 : Math.round(width * 0.09);

  const styleLines = [
    `Style: Default,${fontName},${fontSize},&H0000D7FF,&H00FFFFFF,&H00000000,&HAA0F172A,-1,0,0,0,100,100,0,0,${borderStyle},${outline},${shadow},${alignment},${marginLR},${marginLR},${marginV},1`,
    ...SPEAKER_ASS_PRIMARY.map(
      (primary, idx) =>
        `Style: Spk${idx},${fontName},${fontSize},${primary},&H00FFFFFF,&H00000000,&HAA0F172A,-1,0,0,0,100,100,0,0,${borderStyle},${outline},${shadow},${alignment},${marginLR},${marginLR},${marginV},1`
    ),
  ];

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styleLines,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const events: string[] = [];
  for (const cap of manifest.captions) {
    const startCs = Math.round(Math.max(0, cap.startSec) * 100);
    const endCs = Math.max(startCs + 8, Math.round(Math.max(cap.startSec + 0.08, cap.endSec) * 100));
    const start = formatAssTime(startCs / 100);
    const end = formatAssTime(endCs / 100);
    const spkStyle =
      useSpeakerColor && typeof cap.speakerId === 'number'
        ? `Spk${Math.abs(cap.speakerId) % SPEAKER_ASS_PRIMARY.length}`
        : 'Default';
    const accentHex =
      useSpeakerColor && typeof cap.speakerId === 'number'
        ? SPEAKER_ASS_COLORS[Math.abs(cap.speakerId) % SPEAKER_ASS_COLORS.length]
        : '&H0000D7FF';

    let body = escapeAssText(cap.text);
    if (style?.textCase === 'upper') body = body.toUpperCase();

    if ((isKaraoke || useWordEmphasis) && cap.words && cap.words.length > 0) {
      let cursorCs = startCs;
      const parts: string[] = [];
      for (const w of cap.words) {
        const wStartCs = Math.max(cursorCs, Math.round(Math.max(0, w.startSec) * 100));
        const wEndCs = Math.max(wStartCs + 1, Math.min(endCs, Math.round(w.endSec * 100)));
        const gapCs = wStartCs - cursorCs;
        const durCs = Math.max(1, wEndCs - wStartCs);
        const wt = escapeAssText(style?.textCase === 'upper' ? w.word.toUpperCase() : w.word);
        const strongWord = useWordEmphasis && (w.word.length >= 7 || /\d/.test(w.word) || /[!?]$/.test(w.word));
        if (isKaraoke) {
          const leadGap = gapCs > 0 ? `{\\k${gapCs}}` : '';
          parts.push(
            strongWord
              ? `${leadGap}{\\kf${durCs}\\b1\\fscx108\\fscy108\\c${accentHex}}${wt}{\\r${spkStyle}}`
              : `${leadGap}{\\kf${durCs}}${wt}`
          );
        } else {
          parts.push(strongWord ? `{\\b1\\fscx106\\fscy106\\c${accentHex}}${wt}{\\r${spkStyle}}` : wt);
        }
        cursorCs = wEndCs;
      }
      body = parts.join(' ');
    }

    events.push(`Dialogue: 0,${start},${end},${spkStyle},,0,0,0,,${body}`);
  }

  return [...header, ...events, ''].join('\n');
}

export function buildLutFilter(lutPreset?: ValidatedClipManifest['framing']['lutPreset']): string {
  switch (lutPreset) {
    case 'warm-cinema':
      return ',eq=contrast=1.06:saturation=1.12:brightness=0.01,colorbalance=rs=0.04:gs=0.01:bs=-0.04:rh=0.03:bh=-0.03';
    case 'cool-studio':
      return ',eq=contrast=1.05:saturation=0.96:brightness=0.01,colorbalance=rs=-0.03:gs=0.01:bs=0.05';
    case 'crisp-podcast':
      return ',eq=contrast=1.09:saturation=1.06:gamma=1.02,unsharp=3:3:0.35:3:3:0.0';
    case 'high-contrast':
      return ',eq=contrast=1.18:saturation=1.1:brightness=-0.01';
    default:
      return '';
  }
}

function clampHorizontalSafeRatio(focusX: number): number {
  const clampedPct = Math.max(10, Math.min(90, Number.isFinite(focusX) ? focusX : 50));
  return clampedPct / 100;
}

function buildShotFocusExpr(
  shots: ValidatedShotPlanEntry[],
  easingMode: ValidatedShotPlan['easingMode'],
  field: 'focusX' | 'topFocusX' | 'bottomFocusX',
  enforceSafeMargin: boolean
): string {
  const toRatio = (val: number) =>
    enforceSafeMargin ? clampHorizontalSafeRatio(val) : Math.max(0, Math.min(100, val)) / 100;

  if (shots.length === 1) return toRatio(shots[0][field]).toFixed(4);
  const first = toRatio(shots[0][field]);
  if (shots.every((s) => Math.abs(toRatio(s[field]) - first) < 0.001)) {
    return first.toFixed(4);
  }

  const segExprs: string[] = [];
  for (let i = 0; i < shots.length - 1; i++) {
    const curr = shots[i];
    const next = shots[i + 1];
    const segLen = Math.max(0, curr.endSec - curr.startSec);
    const currR = toRatio(curr[field]);
    const nextR = toRatio(next[field]);
    const delta = nextR - currR;

    // Snap immediately on hard scene cuts or large camera jumps (>= 18%).
    if (
      !next.isSceneCut &&
      Math.abs(delta) < 0.18 &&
      curr.layout === next.layout &&
      (easingMode === 'smooth' || easingMode === 'ease-in-out') &&
      Math.abs(delta) >= 0.001 &&
      segLen >= 0.15
    ) {
      const rampDur = Math.min(0.85, segLen * 0.42);
      const rampStart = curr.endSec - rampDur;
      const sign = delta >= 0 ? '+' : '-';
      const uExpr = `min(1,max(0,(t-${rampStart.toFixed(3)})/${rampDur.toFixed(3)}))`;
      const easeExpr =
        easingMode === 'ease-in-out' ? `(${uExpr})*(${uExpr})*(3-2*(${uExpr}))` : uExpr;
      segExprs.push(
        `if(lt(t,${rampStart.toFixed(3)}),${currR.toFixed(4)},(${currR.toFixed(4)}${sign}${Math.abs(delta).toFixed(4)}*(${easeExpr})))`
      );
    } else {
      segExprs.push(currR.toFixed(4));
    }
  }

  let expr = toRatio(shots[shots.length - 1][field]).toFixed(4);
  for (let i = shots.length - 2; i >= 0; i--) {
    expr = `if(lt(t,${shots[i].endSec.toFixed(3)}),${segExprs[i]},${expr})`;
  }
  return `min(1,max(0,${expr}))`;
}

function buildLayoutEnableExpr(shots: ValidatedShotPlanEntry[], layout: ShotPlanLayout): string {
  const runs: Array<{ start: number; end: number | null }> = [];
  shots.forEach((shot, i) => {
    if (shot.layout !== layout) return;
    const endT = i === shots.length - 1 ? null : shot.endSec;
    const prev = runs[runs.length - 1];
    if (prev && prev.end !== null && Math.abs(prev.end - shot.startSec) < 0.01) {
      prev.end = endT;
    } else {
      runs.push({ start: shot.startSec, end: endT });
    }
  });
  if (runs.length === 0) return '0';
  return runs
    .map((r) => {
      if (r.start <= 0.001 && r.end === null) return '1';
      if (r.start <= 0.001 && r.end !== null) return `lt(t,${r.end.toFixed(3)})`;
      if (r.end === null) return `gte(t,${r.start.toFixed(3)})`;
      return `between(t,${r.start.toFixed(3)},${r.end.toFixed(3)})`;
    })
    .join('+');
}

/**
 * Compiles a versioned ShotPlan (solo_track | two_up | blur_fit | screen_plus_face)
 * into a deterministic FFmpeg filter_complex graph with optional word-level ASS burn-in.
 */
export function buildClipCutFiltergraph(params: {
  shotPlan: ValidatedShotPlan;
  manifest: ValidatedClipManifest;
  width: number;
  height: number;
  assPath: string | null;
}): string {
  const { shotPlan, manifest, width, height, assPath } = params;
  const w = Math.max(2, Math.floor(width / 2) * 2);
  const h = Math.max(2, Math.floor(height / 2) * 2);
  const halfH = Math.max(2, Math.floor(h / 4) * 2);
  const shots = [...shotPlan.shots].sort((a, b) => a.startSec - b.startSec);

  const hasSolo = shots.some((s) => s.layout === 'solo_track');
  const hasTwoUp = shots.some((s) => s.layout === 'two_up');
  const hasBlur = shots.some((s) => s.layout === 'blur_fit');
  const hasScreenFace = shots.some((s) => s.layout === 'screen_plus_face');

  const preCrop =
    manifest.framing.stripSourceBars && manifest.framing.sourceCropRect
      ? `crop=${manifest.framing.sourceCropRect.width}:${manifest.framing.sourceCropRect.height}:${manifest.framing.sourceCropRect.x}:${manifest.framing.sourceCropRect.y},`
      : '';
  const srcPrefix = `[0:v]${preCrop}fps=30,setpts=PTS-STARTPTS`;

  const primarySolo = shots.find((s) => s.layout === 'solo_track') ?? shots[0];
  const primaryTwoUp = shots.find((s) => s.layout === 'two_up') ?? shots[0];
  const primaryBlur = shots.find((s) => s.layout === 'blur_fit') ?? shots[0];
  const primaryScreen = shots.find((s) => s.layout === 'screen_plus_face') ?? shots[0];

  const soloFocusExpr = buildShotFocusExpr(shots, shotPlan.easingMode, 'focusX', true);
  const twoUpTopExpr = buildShotFocusExpr(shots, shotPlan.easingMode, 'topFocusX', false);
  const twoUpBotExpr = buildShotFocusExpr(shots, shotPlan.easingMode, 'bottomFocusX', false);
  const screenBotExpr = buildShotFocusExpr(shots, shotPlan.easingMode, 'bottomFocusX', true);

  const splitDividerFor = (shot: ValidatedShotPlanEntry) => {
    const gap = Math.max(0, Math.min(12, Math.round(shot.splitGapPx)));
    if (shot.splitDivider && gap > 0) {
      return `,drawbox=x=0:y=${Math.max(0, halfH - Math.ceil(gap / 2))}:w=${w}:h=${gap}:color=black@0.85:t=fill,drawbox=x=0:y=${halfH}:w=${w}:h=1:color=white@0.45:t=fill`;
    }
    return shot.splitDivider ? `,drawbox=x=0:y=${halfH}:w=${w}:h=2:color=white@0.55:t=fill` : '';
  };

  const buildBranch = (inLabel: string, layout: ShotPlanLayout, outLabel: string): string => {
    if (layout === 'solo_track') {
      const safeZ = Math.max(1, Math.min(1.35, primarySolo.zoom * (primarySolo.punchInZoom ? 1.06 : 1))).toFixed(3);
      const yNorm = Math.max(-1, Math.min(1, primarySolo.offsetY / 100)).toFixed(4);
      return `${inLabel}crop=w='trunc(min(iw,ih*${w}/${h})/2/${safeZ})*2':h='trunc(min(ih,iw*${h}/${w})/2/${safeZ})*2':x='trunc(min(iw-ow,max(0,iw*(${soloFocusExpr})-ow/2))/2)*2':y='trunc(min(ih-oh,max(0,((ih-oh)/2)*(1+(${yNorm}))))/2)*2',scale=${w}:${h}:flags=fast_bilinear,setsar=1,format=yuv420p${outLabel}`;
    }
    if (layout === 'blur_fit') {
      const yNorm = Math.max(-1, Math.min(1, primaryBlur.offsetY / 100)).toFixed(4);
      const vig = primaryBlur.cinemaVignette ? ',vignette=PI/4' : '';
      return `${inLabel}split=2[bf_bg_in][bf_fg_in];[bf_bg_in]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=24:6,setsar=1${vig}[bf_bg];[bf_fg_in]scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[bf_fg];[bf_bg][bf_fg]overlay=(W-w)/2:(H-h)/2*(1+(${yNorm})),setsar=1,format=yuv420p${outLabel}`;
    }
    if (layout === 'two_up') {
      const tz = Math.max(1, Math.min(1.35, primaryTwoUp.topZoom)).toFixed(3);
      const bz = Math.max(1, Math.min(1.35, primaryTwoUp.bottomZoom)).toFixed(3);
      const ty = Math.max(-1, Math.min(1, primaryTwoUp.topOffsetY / 100)).toFixed(4);
      const by = Math.max(-1, Math.min(1, primaryTwoUp.bottomOffsetY / 100)).toFixed(4);
      const div = splitDividerFor(primaryTwoUp);
      return `${inLabel}split=2[tu_t_in][tu_b_in];[tu_t_in]crop=w='trunc(min(iw,ih*${w}/${halfH})/2/${tz})*2':h='trunc(min(ih,iw*${halfH}/${w})/2/${tz})*2':x='trunc(min(iw-ow,max(0,iw*(${twoUpTopExpr})-ow/2))/2)*2':y='trunc(min(ih-oh,max(0,((ih-oh)/2)*(1+(${ty}))))/2)*2',scale=${w}:${halfH},setsar=1[tu_t];[tu_b_in]crop=w='trunc(min(iw,ih*${w}/${halfH})/2/${bz})*2':h='trunc(min(ih,iw*${halfH}/${w})/2/${bz})*2':x='trunc(min(iw-ow,max(0,iw*(${twoUpBotExpr})-ow/2))/2)*2':y='trunc(min(ih-oh,max(0,((ih-oh)/2)*(1+(${by}))))/2)*2',scale=${w}:${halfH},setsar=1[tu_b];[tu_t][tu_b]vstack=inputs=2${halfH * 2 === h ? '' : `,scale=${w}:${h}`}${div},setsar=1,format=yuv420p${outLabel}`;
    }
    // screen_plus_face: wide crisp screen capture on top half + face-tracked speaker on bottom half
    const bz = Math.max(1, Math.min(1.35, primaryScreen.bottomZoom)).toFixed(3);
    const by = Math.max(-1, Math.min(1, primaryScreen.bottomOffsetY / 100)).toFixed(4);
    const div = splitDividerFor(primaryScreen);
    return `${inLabel}split=2[sf_t_in][sf_b_in];[sf_t_in]scale=${w}:${halfH}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${w}:${halfH}:(ow-iw)/2:(oh-ih)/2:black,setsar=1[sf_t];[sf_b_in]crop=w='trunc(min(iw,ih*${w}/${halfH})/2/${bz})*2':h='trunc(min(ih,iw*${halfH}/${w})/2/${bz})*2':x='trunc(min(iw-ow,max(0,iw*(${screenBotExpr})-ow/2))/2)*2':y='trunc(min(ih-oh,max(0,((ih-oh)/2)*(1+(${by}))))/2)*2',scale=${w}:${halfH},setsar=1[sf_b];[sf_t][sf_b]vstack=inputs=2${halfH * 2 === h ? '' : `,scale=${w}:${h}`}${div},setsar=1,format=yuv420p${outLabel}`;
  };

  const activeLayouts: ShotPlanLayout[] = [];
  if (hasSolo) activeLayouts.push('solo_track');
  if (hasTwoUp) activeLayouts.push('two_up');
  if (hasBlur) activeLayouts.push('blur_fit');
  if (hasScreenFace) activeLayouts.push('screen_plus_face');
  if (activeLayouts.length === 0) activeLayouts.push('solo_track');

  const chains: string[] = [];
  if (activeLayouts.length === 1) {
    chains.push(buildBranch(`${srcPrefix},`, activeLayouts[0], '[vbase]'));
  } else {
    const splitOutLabels = activeLayouts.map((l) => `[in_${l}]`);
    chains.push(`${srcPrefix},split=${activeLayouts.length}${splitOutLabels.join('')}`);
    activeLayouts.forEach((layout) => {
      chains.push(buildBranch(`[in_${layout}]`, layout, `[out_${layout}]`));
    });
    let current = `[out_${activeLayouts[0]}]`;
    for (let i = 1; i < activeLayouts.length; i++) {
      const layout = activeLayouts[i];
      const enableExpr = buildLayoutEnableExpr(shots, layout);
      const nextLabel = i === activeLayouts.length - 1 ? '[vbase]' : `[mix_${i}]`;
      chains.push(`${current}[out_${layout}]overlay=0:0:enable='${enableExpr}':shortest=0${nextLabel}`);
      current = nextLabel;
    }
  }

  const lutSuffix = buildLutFilter(manifest.framing.lutPreset);
  if (assPath) {
    const escaped = assPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
    chains.push(`[vbase]${lutSuffix ? lutSuffix.slice(1) + ',' : ''}fps=30,setpts=PTS-STARTPTS,ass='${escaped}',format=yuv420p[vout]`);
  } else {
    chains.push(`[vbase]${lutSuffix ? lutSuffix.slice(1) + ',' : ''}fps=30,setpts=PTS-STARTPTS,format=yuv420p[vout]`);
  }
  return chains.join(';');
}

let cachedNvencAvailable: boolean | null = null;

async function detectNvencAvailable(): Promise<boolean> {
  if (cachedNvencAvailable !== null) return cachedNvencAvailable;
  cachedNvencAvailable = await new Promise<boolean>((resolve) => {
    const proc = spawn(FFMPEG_PATH, ['-hide_banner', '-encoders'], {
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '';
    proc.stdout.on('data', (c: Buffer) => {
      out += c.toString('utf8');
    });
    proc.on('error', () => resolve(false));
    proc.on('close', () => resolve(/\bh264_nvenc\b/.test(out)));
  });
  return cachedNvencAvailable;
}

export function resolveVideoEncoderArgs(
  quality: ValidatedClipManifest['framing']['quality'],
  useNvenc: boolean
): { encoderName: string; args: string[] } {
  const crf =
    quality === 'high'
      ? '18'
      : quality === 'small' || quality === 'low'
        ? '28'
        : '23';
  if (useNvenc) {
    return {
      encoderName: 'h264_nvenc',
      args: [
        '-c:v',
        'h264_nvenc',
        '-preset',
        'p4',
        '-tune',
        'hq',
        '-rc',
        'vbr',
        '-cq',
        crf,
        '-b:v',
        '0',
      ],
    };
  }
  return {
    encoderName: 'libx264',
    args: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', crf],
  };
}

function runFfmpeg(
  args: string[],
  options?: {
    signal?: AbortSignal;
    durationSec?: number;
    onProgress?: (pct: number) => void;
  }
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG_PATH, args, { shell: false, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderrTail = '';
    let lastReportedPct = -1;

    const onAbort = () => proc.kill('SIGTERM');
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderrTail = (stderrTail + text).slice(-2000);
      if (options?.onProgress && options.durationSec && options.durationSec > 0) {
        const match = text.match(/time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
        if (match) {
          const secs = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
          const pct = Math.max(0, Math.min(99, Math.round((secs / options.durationSec) * 100)));
          if (pct >= lastReportedPct + 5) {
            lastReportedPct = pct;
            options.onProgress(pct);
          }
        }
      }
    });

    proc.on('error', (err) => {
      options?.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    proc.on('close', (code) => {
      options?.signal?.removeEventListener('abort', onAbort);
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg exited with code ${code}: ${stderrTail.trim()}`));
    });
  });
}

const worker = new Worker<RenderJobData>(
  RENDER_QUEUE_NAME,
  async (job) => {
    const { jobId, sourceKey, manifest } = job.data;
    const safeSourceKey = validateSafeObjectKey(sourceKey, 'uploads/');
    const tmpBase = path.resolve(os.tmpdir());
    const workDir = await mkdtemp(path.join(tmpBase, 'clipcut-'));
    const abortCtrl = new AbortController();

    const assertInsideTmp = (p: string) => {
      const resolved = path.resolve(p);
      if (!resolved.startsWith(workDir + path.sep)) {
        throw new Error('Path traversal rejected');
      }
      return resolved;
    };

    try {
      if ((await redis.get(`clipcut:cancel:${jobId}`)) === '1') {
        await updateJob(jobId, { stage: 'cancelled', progress: 0, message: 'Cancelled before start' });
        await sendSignedWebhook({
          event: 'job.cancelled',
          jobId,
          clipId: manifest.clipId,
          stage: 'cancelled',
          timestamp: new Date().toISOString(),
        });
        return;
      }

      await updateJob(jobId, { stage: 'downloading', progress: 10, message: 'Downloading source media' });
      const inputPath = assertInsideTmp(path.join(workDir, 'input.mp4'));
      const outputPath = assertInsideTmp(path.join(workDir, 'output.mp4'));
      await downloadObjectToFile(safeSourceKey, inputPath);

      const { width, height } = resolveOutputDimensions(manifest);
      let assPath: string | null = null;
      if (manifest.burnCaptions && manifest.captions.length > 0) {
        assPath = assertInsideTmp(path.join(workDir, 'captions.ass'));
        await writeFile(assPath, buildAssFromManifest(manifest, width, height), 'utf8');
      }

      const mainSeg = manifest.segments.find((s) => s.kind === 'main') ?? manifest.segments[0];
      const trimStart = Math.max(0, mainSeg.startSec);
      const trimDur = Math.max(0.1, mainSeg.durationSec);

      const baseShotPlan = job.data.shotPlan
        ? {
            ...job.data.shotPlan,
            clipId: manifest.clipId,
            keepOverride: job.data.keepOverride ?? job.data.shotPlan.keepOverride,
          }
        : synthesizeShotPlanFromManifest(manifest, {
            keepOverride: job.data.keepOverride,
          });

      await updateJob(jobId, {
        stage: 'analyzing',
        progress: 24,
        clipId: manifest.clipId,
        renderRevision: baseShotPlan.renderRevision,
        keepOverride: baseShotPlan.keepOverride,
        message: baseShotPlan.keepOverride
          ? 'Preserving manual keepOverride ShotPlan'
          : 'Running shot classification & speaker scoring',
      });

      const intel = await analyzeShotIntelligence({
        sourceKey: safeSourceKey,
        trimStartSec: trimStart,
        trimDurationSec: trimDur,
        manifest,
        shotPlan: baseShotPlan,
        signal: abortCtrl.signal,
      });
      const shotPlan = intel.shotPlan;
      const renderRevision = shotPlan.renderRevision;

      const filterComplex = buildClipCutFiltergraph({
        shotPlan,
        manifest,
        width,
        height,
        assPath,
      });

      const encPref =
        manifest.framing.encoderPreference ??
        ((process.env.FFMPEG_ENCODER?.trim() as 'auto' | 'nvenc' | 'libx264') || 'auto');
      const useNvenc =
        encPref === 'nvenc'
          ? true
          : encPref === 'libx264'
            ? false
            : await detectNvencAvailable();
      const encoder = resolveVideoEncoderArgs(manifest.framing.quality, useNvenc);
      const loudnessNormalized = Boolean(manifest.framing.loudnessNormalize);
      const audioFilter = loudnessNormalized
        ? 'asetpts=PTS-STARTPTS,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=async=1:first_pts=0'
        : 'asetpts=PTS-STARTPTS,aresample=async=1:first_pts=0';

      await updateJob(jobId, {
        stage: 'rendering',
        progress: 40,
        clipId: manifest.clipId,
        renderRevision,
        keepOverride: shotPlan.keepOverride,
        encoderUsed: encoder.encoderName,
        analyzerBackend: intel.backend,
        loudnessNormalized,
        introFlagged: intel.introFlagged,
        recommendedIntroTrimSec: intel.recommendedIntroTrimSec,
        message: `Encoding ShotPlan rev-${renderRevision} via ${encoder.encoderName} (${shotPlan.shots.length} shot${shotPlan.shots.length === 1 ? '' : 's'})`,
      });

      const args = [
        '-y',
        '-ss',
        trimStart.toFixed(3),
        '-t',
        trimDur.toFixed(3),
        '-i',
        inputPath,
        '-filter_complex',
        filterComplex,
        '-map',
        '[vout]',
        '-map',
        '0:a?',
        '-r',
        '30',
        '-g',
        '60',
        ...encoder.args,
        '-pix_fmt',
        'yuv420p',
        '-af',
        audioFilter,
        '-c:a',
        'aac',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        outputPath,
      ];

      await runFfmpeg(args, {
        signal: abortCtrl.signal,
        durationSec: trimDur,
        onProgress: (encodePct) => {
          const mapped = 40 + Math.round(encodePct * 0.5);
          void updateJob(jobId, {
            stage: 'rendering',
            progress: mapped,
            message: `Encoding rev-${renderRevision} via ${encoder.encoderName} (${encodePct}%)`,
          });
        },
      });

      const info = await stat(outputPath);
      const outputKey = buildSafeRevisionOutputKey(manifest.clipId, renderRevision);
      const outputFilename = `${manifest.clipId}-rev-${renderRevision}.mp4`;
      await uploadFileToObject({ key: outputKey, filePath: outputPath, contentType: 'video/mp4' });
      // Remove superseded rev-<old>.mp4 objects only after rev-<new>.mp4 is safely uploaded.
      const purgedRevisionsCount = await purgeSupersededRevisionObjects(
        manifest.clipId,
        outputKey
      ).catch(() => 0);
      const outputUrl = await presignDownloadUrl(outputKey, outputFilename);

      await updateJob(jobId, {
        stage: 'completed',
        progress: 100,
        message: `Render completed (rev-${renderRevision} · ${encoder.encoderName}${purgedRevisionsCount > 0 ? ` · cleaned ${purgedRevisionsCount} old rev` : ''})`,
        clipId: manifest.clipId,
        renderRevision,
        keepOverride: shotPlan.keepOverride,
        outputKey,
        outputUrl,
        outputFilename,
        outputSizeBytes: info.size,
        outputDurationSec: manifest.totalDurationSec,
        encoderUsed: encoder.encoderName,
        analyzerBackend: intel.backend,
        loudnessNormalized,
        purgedRevisionsCount,
        introFlagged: intel.introFlagged,
        recommendedIntroTrimSec: intel.recommendedIntroTrimSec,
      });

      await sendSignedWebhook({
        event: 'job.completed',
        jobId,
        clipId: manifest.clipId,
        renderRevision,
        keepOverride: shotPlan.keepOverride,
        stage: 'completed',
        outputUrl,
        outputKey,
        outputFilename,
        outputSizeBytes: info.size,
        outputDurationSec: manifest.totalDurationSec,
        encoderUsed: encoder.encoderName,
        analyzerBackend: intel.backend,
        loudnessNormalized,
        purgedRevisionsCount,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Worker render failed';
      await updateJob(jobId, { stage: 'failed', error: msg, message: msg });
      await sendSignedWebhook({
        event: 'job.failed',
        jobId,
        clipId: manifest.clipId,
        renderRevision: job.data.shotPlan?.renderRevision ?? manifest.shotPlan?.renderRevision,
        keepOverride: job.data.keepOverride ?? job.data.shotPlan?.keepOverride,
        stage: 'failed',
        error: msg,
        timestamp: new Date().toISOString(),
      });
      throw err;
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  },
  { connection: redis, concurrency: WORKER_CONCURRENCY }
);

worker.on('failed', (job, err) => {
  console.error(`[clipcut-worker] Job ${job?.id} failed:`, err.message);
});

console.log(`[clipcut-worker] Listening on queue "${RENDER_QUEUE_NAME}" (concurrency=${WORKER_CONCURRENCY})`);
