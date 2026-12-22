import React, { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Download,
  Film,
  Info,
  Link2,
  Loader2,
  Plus,
  Scissors,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AdvancedLogsDrawer } from './components/AdvancedLogsDrawer';
import { BackendSettingsModal } from './components/BackendSettingsModal';
import {
  BatchExportQueuePanel,
  BatchQueueItem,
} from './components/BatchExportQueuePanel';
import { RecoveryErrorCard } from './components/RecoveryErrorCard';
import { ClipEditorModal } from './components/ClipEditorModal';
import { ExportSettingsPanel } from './components/ExportSettingsPanel';
import { ClipQueueState, GeneratedClipsList } from './components/GeneratedClipsList';
import { MomentsPanel } from './components/MomentsPanel';
import { ReelsFeedModal } from './components/ReelsFeedModal';
import { VideoTimeline } from './components/VideoTimeline';
import {
  BatchRenderJob,
  ClipResult,
  getRecommendedBatchConcurrency,
  useFfmpegClipper,
} from './hooks/useFfmpegClipper';
import {
  appendRevisionCacheBuster,
  AutoClipDurationPreset,
  CaptionLine,
  CaptionStyleSettings,
  computeClipRenderSignature,
  DEFAULT_CAPTION_STYLE,
  GeneratedClip,
  isClipRenderCurrent,
  RecentCaptionEntry,
  VideoSlotId,
  VideoSlotState,
} from './types/studio';
import { applyBrandKitToClip, type BrandKit } from './utils/brandKits';
import {
  clearRecentCaptions,
  loadRecentCaptions,
  removeRecentCaption,
  saveRecentCaption,
} from './utils/captionCanvas';
import {
  EXPORT_PRESETS,
  ExportSettings,
  fitSegmentsToTrimRange,
  FramingMode,
  FramingSegment,
} from './utils/exportPresets';
import {
  buildMergedClipFromPair,
  buildSplicedSequenceForClip,
} from './utils/sequenceBuilder';
import {
  applyStyleTemplateToClips,
  extractClipStyleTemplate,
} from './utils/styleBroadcast';
import { clamp, extractFilenameFromUrl, formatBytes, roundSeconds } from './utils/time';
import type { PrivacyMode } from './types/manifest';
import { buildClipManifest, buildManifestIdempotencyKey } from './utils/manifestBuilder';
import { buildShotPlanFromClip } from './utils/shotPlanBuilder';
import { buildSourceId } from './utils/audioChunkCache';
import { humanizeStatusMessage, SLOW_BROWSER_RENDER_HINT } from './utils/userMessages';
import {
  BackendSettings,
  cancelJob,
  checkBackendReachable,
  CloudJobRecord,
  createJob,
  isTerminalJobStage,
  loadBackendSettings,
  LOCAL_ONLY_DURATION_WARN_SEC,
  LOCAL_ONLY_SIZE_WARN_BYTES,
  pollJobUntilComplete,
  purgeJobArtifacts,
  resolveBackendEndpoint,
  saveBackendSettings,
  uploadSourceMultipart,
} from './services/cloudRender';
import {
  analyzeVideoMoments,
  fetchGeminiServerStatus,
  generateLocal30sClips,
  MomentCountOption,
  splitRangeIntoTranscribeChunks,
  transcribeClipChunks,
  VideoMoment,
} from './utils/videoAnalysis';

const QUICK_OFFSETS = [-2, -1, 1, 2] as const;

function getClipFramingModeForKey(clip: GeneratedClip): FramingMode {
  return clip.settings.framingSegments[0]?.mode ?? clip.settings.framingMode;
}

function buildClipDedupKey(startSec: number, endSec: number, framingMode: FramingMode): string {
  return `${Math.round(startSec * 10) / 10}|${Math.round(endSec * 10) / 10}|${framingMode}`;
}

function dedupeGeneratedClips(list: GeneratedClip[]): GeneratedClip[] {
  const seen = new Set<string>();
  const result: GeneratedClip[] = [];
  for (const clip of list) {
    const key = buildClipDedupKey(clip.startSec, clip.endSec, getClipFramingModeForKey(clip));
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clip);
  }
  return result;
}

function createEmptySlot(id: VideoSlotId, label: string): VideoSlotState {
  return {
    id,
    label,
    file: null,
    url: null,
    duration: 0,
    width: 0,
    height: 0,
    origin: null,
  };
}

function scheduleRevokeStaleObjectUrl(staleUrl: string | undefined, nextUrl: string | undefined) {
  if (!staleUrl || !staleUrl.startsWith('blob:') || staleUrl === nextUrl) return;
  window.setTimeout(() => {
    try {
      URL.revokeObjectURL(staleUrl);
    } catch {
      // Ignore already-revoked URL
    }
  }, 1500);
}

function applyExportResultToClip(
  clip: GeneratedClip,
  res: NonNullable<GeneratedClip['exportResult']>
): GeneratedClip {
  const prevUrl = clip.outputUrl ?? clip.exportResult?.url;
  scheduleRevokeStaleObjectUrl(prevUrl, res.url);
  const nextRevision = Math.max(
    1,
    Math.floor(res.renderRevision ?? clip.renderRevision ?? 1)
  );
  const engine: 'local' | 'worker' = res.renderEngine ?? clip.renderEngine ?? 'local';
  return {
    ...clip,
    exportResult: {
      ...res,
      renderRevision: nextRevision,
      renderEngine: engine,
      ...(res.encoderUsed ? { encoderUsed: res.encoderUsed } : {}),
    },
    outputUrl: res.url,
    updatedAt: Date.now(),
    renderRevision: nextRevision,
    renderedRevision: nextRevision,
    isDirty: false,
    renderEngine: engine,
    ...(res.encoderUsed ? { encoderUsed: res.encoderUsed } : {}),
    renderedSignature: computeClipRenderSignature(clip),
  };
}

function queueItemToTempClip(item: BatchQueueItem): GeneratedClip {
  return {
    id: item.clipId ?? item.id,
    title: item.title,
    startSec: item.startSec,
    endSec: item.endSec,
    settings: { ...item.settingsSnapshot },
    captions: item.captions ?? [],
    burnCaptions: Boolean(item.burnCaptions),
    captionsAreAssembled: Boolean(item.captionsAreAssembled),
    trimIntroSec: item.trimIntroSec,
    captionsOffsetAppliedSec: item.captionsOffsetAppliedSec,
    captionStyle: item.captionStyle,
    insertions: item.sequenceItems ?? [],
    insertionPlacement: item.insertionPlacement ?? 'after',
    duckUnderlyingAudio: Boolean(item.duckUnderlyingAudio),
    source: item.captionsAreAssembled ? 'merged' : 'batch',
    createdAt: Date.now(),
    exportResult: item.result,
    outputUrl: item.result?.url,
  };
}

function momentToGeneratedClip(
  moment: VideoMoment,
  index: number,
  duration: number,
  baseSettings: ExportSettings,
  source: 'ai' | 'local'
): GeneratedClip {
  const maxBound = duration > 0 ? duration : moment.endSec;
  const startSec = roundSeconds(clamp(moment.startSec, 0, Math.max(0, maxBound - 0.1)));
  const endSec = roundSeconds(clamp(moment.endSec, Math.min(maxBound, startSec + 0.1), maxBound));
  const mode: FramingMode = moment.framingMode ?? baseSettings.framingMode;
  const focusX =
    typeof moment.focusX === 'number' && Number.isFinite(moment.focusX)
      ? Math.round(clamp(moment.focusX, 0, 100))
      : baseSettings.focusX;

  const seg: FramingSegment = {
    id: `seg-${index}-1`,
    startSec,
    endSec,
    focusX,
    topFocusX: 25,
    bottomFocusX: 75,
    mode,
  };

  return {
    id: `clip-${source}-${Date.now()}-${index}-${Math.floor(Math.random() * 1000)}`,
    title: moment.title,
    reason: moment.reason,
    startSec,
    endSec,
    settings: {
      ...baseSettings,
      focusX,
      framingMode: mode,
      framingSegments: [seg],
    },
    captions: [],
    burnCaptions: true,
    insertions: [],
    insertionPlacement: 'after',
    duckUnderlyingAudio: false,
    source,
    createdAt: Date.now(),
  };
}

export default function App() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const logContainerRef = useRef<HTMLDivElement | null>(null);
  const sourceUrlRef = useRef<string | null>(null);
  const urlAbortRef = useRef<AbortController | null>(null);
  const lastTimeFlushRef = useRef(0);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [sourceOrigin, setSourceOrigin] = useState<'file' | 'url' | null>(null);
  const [duration, setDuration] = useState<number>(0);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [resolution, setResolution] = useState<{ width: number; height: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isPlayingSegment, setIsPlayingSegment] = useState(false);

  const [videoLinkInput, setVideoLinkInput] = useState('');
  const [showUrlBar, setShowUrlBar] = useState(false);
  const [isFetchingUrl, setIsFetchingUrl] = useState(false);
  const [urlFetchProgress, setUrlFetchProgress] = useState<number | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);

  const [startInput, setStartInput] = useState<string>('0');
  const [endInput, setEndInput] = useState<string>('0');

  const [defaultExportSettings, setDefaultExportSettings] = useState<ExportSettings>(() => {
    let initialMode: PrivacyMode = 'local-only';
    try {
      const saved = localStorage.getItem('clipcut_privacy_mode_v1');
      if (saved === 'ephemeral-cloud' || saved === 'local-helper' || saved === 'local-only') {
        initialMode = saved;
      }
    } catch {
      // Ignore storage errors
    }
    const presetId = initialMode === 'local-only' ? 'draft-720p' : 'shorts-reels-916';
    const basePreset =
      EXPORT_PRESETS.find((p) => p.id === presetId) ?? EXPORT_PRESETS[0];
    return {
      ...basePreset.settings,
      focusX: 50,
      topFocusX: 25,
      bottomFocusX: 75,
      framingSegments: [],
      cueTransitionMode: 'step',
      stripSourceBars: false,
      sourceCropRect: null,
    };
  });

  const [hasServerGeminiKey, setHasServerGeminiKey] = useState(false);
  const [geminiApiKey, setGeminiApiKey] = useState('');
  const [momentFocusPrompt, setMomentFocusPrompt] = useState('');
  const [momentCount, setMomentCount] = useState<MomentCountOption>('auto');
  const [autoClipDuration, setAutoClipDuration] = useState<AutoClipDurationPreset>(30);
  const [analyzingTask, setAnalyzingTask] = useState<'moments' | 'auto-clips' | null>(null);
  const [retryStatusMessage, setRetryStatusMessage] = useState<string | null>(null);
  const [skipLocalEdges, setSkipLocalEdges] = useState<boolean>(true);
  const [moments, setMoments] = useState<VideoMoment[]>([]);
  const [activeMomentIndex, setActiveMomentIndex] = useState<number | null>(null);
  const [selectedMomentIndices, setSelectedMomentIndices] = useState<number[]>([]);
  const [momentsError, setMomentsError] = useState<string | null>(null);

  const [generatedClips, setGeneratedClips] = useState<GeneratedClip[]>([]);
  const generatedClipsRef = useRef<GeneratedClip[]>([]);
  generatedClipsRef.current = generatedClips;
  const [editingClipId, setEditingClipId] = useState<string | null>(null);
  const [lastStyledClipId, setLastStyledClipId] = useState<string | null>(null);
  const [isReelsFeedOpen, setIsReelsFeedOpen] = useState(false);

  const [recentCaptions, setRecentCaptions] = useState<RecentCaptionEntry[]>(() =>
    loadRecentCaptions()
  );

  const [batchQueue, setBatchQueue] = useState<BatchQueueItem[]>([]);
  const [isProcessingBatch, setIsProcessingBatch] = useState(false);
  const [isQueuingAll, setIsQueuingAll] = useState(false);
  const [isSavingManualClip, setIsSavingManualClip] = useState(false);
  const [isBatchTranscribing, setIsBatchTranscribing] = useState(false);
  const [batchTranscribeProgress, setBatchTranscribeProgress] = useState('');
  const batchQueueRef = useRef<BatchQueueItem[]>([]);
  batchQueueRef.current = batchQueue;
  const batchAbortRef = useRef<AbortController | null>(null);
  const batchTranscribeAbortRef = useRef<AbortController | null>(null);
  const claimedBatchIdsRef = useRef<Set<string>>(new Set());
  const uiExportMutexRef = useRef(false);
  const queueAllLockRef = useRef(false);
  const saveClipLockRef = useRef<{ key: string; at: number } | null>(null);
  const saveClipCommitBusyRef = useRef(false);

  const [privacyMode, setPrivacyMode] = useState<PrivacyMode>(() => {
    try {
      const saved = localStorage.getItem('clipcut_privacy_mode_v1');
      if (saved === 'ephemeral-cloud' || saved === 'local-helper' || saved === 'local-only') {
        return saved;
      }
    } catch {
      // Ignore storage errors
    }
    return 'local-only';
  });
  const [backendSettings, setBackendSettings] = useState<BackendSettings>(() =>
    loadBackendSettings()
  );
  const [isBackendSettingsOpen, setIsBackendSettingsOpen] = useState(false);
  const [isAdvancedDrawerOpen, setIsAdvancedDrawerOpen] = useState(false);
  const [activeStep, setActiveStep] = useState<1 | 2 | 3>(1);
  const [activeCloudJob, setActiveCloudJob] = useState<CloudJobRecord | null>(null);
  const [activeCloudJobBaseUrl, setActiveCloudJobBaseUrl] = useState<string | null>(null);
  const [isUploadingCloud, setIsUploadingCloud] = useState(false);
  const [cloudUploadPct, setCloudUploadPct] = useState(0);
  const [cloudUploadDetail, setCloudUploadDetail] = useState('');
  const [isPurgingArtifacts, setIsPurgingArtifacts] = useState(false);
  const [backendHealth, setBackendHealth] = useState<'idle' | 'checking' | 'reachable' | 'unreachable'>('idle');
  const [backendHealthReason, setBackendHealthReason] = useState<string>('');
  const [healthCheckNonce, setHealthCheckNonce] = useState(0);
  const [styleApplyFeedback, setStyleApplyFeedback] = useState<string | null>(null);
  const cloudJobAbortRef = useRef<AbortController | null>(null);

  const endpointInfo = useMemo(
    () => resolveBackendEndpoint(privacyMode, backendSettings),
    [backendSettings, privacyMode]
  );
  const isCloudModeSelected = privacyMode !== 'local-only';
  const isCloudUnreachable =
    isCloudModeSelected && endpointInfo.configured && backendHealth === 'unreachable';
  const isCloudReady =
    isCloudModeSelected &&
    endpointInfo.configured &&
    Boolean(endpointInfo.baseUrl) &&
    backendHealth !== 'unreachable';
  const effectiveLocalOnly = !isCloudReady;

  // Lightweight reachability probe when Ephemeral Cloud or Local Helper is selected with an endpoint
  useEffect(() => {
    if (!isCloudModeSelected || !endpointInfo.configured || !endpointInfo.baseUrl) {
      setBackendHealth('idle');
      setBackendHealthReason('');
      return;
    }
    let cancelled = false;
    setBackendHealth('checking');
    setBackendHealthReason('');
    void checkBackendReachable(endpointInfo.baseUrl, 3000).then((res) => {
      if (cancelled) return;
      if (res.reachable) {
        setBackendHealth('reachable');
        setBackendHealthReason('');
      } else {
        setBackendHealth('unreachable');
        setBackendHealthReason(res.reason || 'Endpoint did not respond');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [endpointInfo.baseUrl, endpointInfo.configured, healthCheckNonce, isCloudModeSelected]);

  const isCrossOriginIsolated =
    typeof window !== 'undefined' ? Boolean(window.crossOriginIsolated) : false;

  const {
    isCoreLoaded,
    isLoadingCore,
    isRendering,
    isCanceling,
    progress,
    statusMessage,
    errorMessage,
    clipResult,
    logs,
    appendLog,
    clearLogs,
    clearResult,
    cancelActiveExport,
    cancelAudioExtraction,
    extractClipAudioWav,
    extractClipAudioChunks,
    extractAudioBatchSinglePass,
    clipVideo,
    exportSequence,
    runBatchPool,
    setStatusMessage,
  } = useFfmpegClipper();

  const isLoadingSource = isFetchingUrl;

  const slotsById = useMemo<Record<VideoSlotId, VideoSlotState>>(
    () => ({
      'slot-1': {
        id: 'slot-1',
        label: 'Main Video',
        file: selectedFile,
        url: sourceUrl,
        duration,
        width: resolution?.width ?? 0,
        height: resolution?.height ?? 0,
        origin: sourceOrigin,
      },
      'slot-2': createEmptySlot('slot-2', 'Extra Clip'),
      'slot-3': createEmptySlot('slot-3', 'Extra Clip'),
    }),
    [duration, resolution, selectedFile, sourceOrigin, sourceUrl]
  );

  const queuedClipIds = useMemo(() => {
    const set = new Set<string>();
    for (const item of batchQueue) {
      if (item.clipId) set.add(item.clipId);
    }
    return set;
  }, [batchQueue]);

  const unqueuedMomentsCount = useMemo(() => {
    if (moments.length === 0) return 0;
    let count = 0;
    for (const m of moments) {
      const matched = generatedClips.find(
        (c) => Math.abs(c.startSec - m.startSec) < 0.2 && Math.abs(c.endSec - m.endSec) < 0.2
      );
      if (!matched || !queuedClipIds.has(matched.id)) {
        count++;
      }
    }
    return count;
  }, [generatedClips, moments, queuedClipIds]);

  const activeEditingClip = useMemo(
    () => generatedClips.find((c) => c.id === editingClipId) ?? null,
    [editingClipId, generatedClips]
  );

  useEffect(() => {
    void fetchGeminiServerStatus().then((status) => {
      setHasServerGeminiKey(status.hasServerKey);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
      if (urlAbortRef.current) urlAbortRef.current.abort();
      if (batchAbortRef.current) batchAbortRef.current.abort();
      for (const item of batchQueueRef.current) {
        if (item.result?.url) URL.revokeObjectURL(item.result.url);
      }
      for (const clip of generatedClipsRef.current) {
        if (clip.exportResult?.url) URL.revokeObjectURL(clip.exportResult.url);
        for (const ins of clip.insertions) {
          if (ins.kind === 'image' && ins.imageUrl) URL.revokeObjectURL(ins.imageUrl);
          if (ins.kind === 'video' && ins.sourceUrl) URL.revokeObjectURL(ins.sourceUrl);
        }
      }
    };
  }, []);

  useEffect(() => {
    const el = logContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs]);

  const loadVideoFile = useCallback(
    (file: File, origin: 'file' | 'url' = 'file') => {
      batchAbortRef.current?.abort();
      batchAbortRef.current = null;
      claimedBatchIdsRef.current.clear();
      setIsProcessingBatch(false);
      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
      for (const item of batchQueueRef.current) {
        if (item.result?.url) URL.revokeObjectURL(item.result.url);
      }
      for (const clip of generatedClipsRef.current) {
        if (clip.exportResult?.url) URL.revokeObjectURL(clip.exportResult.url);
      }

      clearResult();
      setBatchQueue([]);
      setGeneratedClips([]);
      setEditingClipId(null);
      setLastStyledClipId(null);
      setIsReelsFeedOpen(false);
      setSourceError(null);
      setIsPlayingSegment(false);
      setMoments([]);
      setActiveMomentIndex(null);
      setSelectedMomentIndices([]);
      setMomentsError(null);
      setRetryStatusMessage(null);

      const nextUrl = URL.createObjectURL(file);
      sourceUrlRef.current = nextUrl;

      setSelectedFile(file);
      setSourceUrl(nextUrl);
      setSourceOrigin(origin);
      setDuration(0);
      setCurrentTime(0);
      setResolution(null);
      setStartInput('0');
      setEndInput('0');
      setShowUrlBar(false);
      setStatusMessage(`Loaded "${file.name}" — trim, auto-generate, or cut clips`);
      appendLog(
        'info',
        `Loaded ${origin === 'url' ? 'remote' : 'local'} video: ${file.name} (${formatBytes(
          file.size
        )})`
      );
    },
    [appendLog, clearResult, setStatusMessage]
  );

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) loadVideoFile(file, 'file');
    event.target.value = '';
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file && file.type.startsWith('video/')) {
      loadVideoFile(file, 'file');
    } else if (file) {
      const msg = `Unsupported file type "${file.type || file.name}". Please choose a video file.`;
      setSourceError(msg);
      appendLog('error', msg);
    }
  };

  const handleLoadFromUrl = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = videoLinkInput.trim();
    if (!trimmed) {
      setSourceError('Paste a direct video link (https://...) first.');
      return;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmed);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw new Error('Only http:// and https:// video links are supported.');
      }
    } catch (err) {
      setSourceError(
        err instanceof Error && err.message.includes('http')
          ? err.message
          : 'Enter a valid video URL (for example, https://example.com/video.mp4).'
      );
      return;
    }

    urlAbortRef.current?.abort();
    const controller = new AbortController();
    urlAbortRef.current = controller;

    setSourceError(null);
    setIsFetchingUrl(true);
    setUrlFetchProgress(null);
    setStatusMessage('Fetching video from link...');
    appendLog('info', `Fetching remote video from ${parsedUrl.toString()}...`);

    try {
      const response = await fetch(parsedUrl.toString(), { signal: controller.signal });
      if (!response.ok) {
        throw new Error(`Remote server returned HTTP ${response.status}.`);
      }
      const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
      if (contentType.includes('text/html')) {
        throw new Error(
          'That link returned a web page instead of a video file. Paste a direct .mp4, .webm, or .mov URL.'
        );
      }

      const totalBytes = Number(response.headers.get('content-length') || 0);
      let blob: Blob;
      if (response.body && totalBytes > 0) {
        const reader = response.body.getReader();
        const chunks: BlobPart[] = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(new Uint8Array(value));
            received += value.byteLength;
            const pct = Math.min(100, Math.round((received / totalBytes) * 100));
            setUrlFetchProgress(pct);
          }
        }
        blob = new Blob(chunks, { type: contentType || 'video/mp4' });
      } else {
        blob = await response.blob();
      }

      if (blob.size === 0) throw new Error('The linked video file is empty.');
      const resolvedType =
        blob.type && blob.type !== 'application/octet-stream' ? blob.type : 'video/mp4';
      const filename = extractFilenameFromUrl(parsedUrl.toString(), resolvedType);
      loadVideoFile(new File([blob], filename, { type: resolvedType }), 'url');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStatusMessage('Video link download canceled');
        return;
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      const friendlyMsg =
        rawMsg === 'Failed to fetch'
          ? 'Unable to fetch this video link (likely blocked by CORS). Download and drop the file locally.'
          : rawMsg;
      setSourceError(friendlyMsg);
      setStatusMessage('Failed to load video link');
      appendLog('error', friendlyMsg);
    } finally {
      setIsFetchingUrl(false);
      setUrlFetchProgress(null);
      if (urlAbortRef.current === controller) urlAbortRef.current = null;
    }
  };

  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video) return;
    const roundedDur = roundSeconds(Number.isFinite(video.duration) ? video.duration : 0);
    setDuration(roundedDur);
    setStartInput('0');
    setEndInput(String(roundedDur));
    if (video.videoWidth && video.videoHeight) {
      setResolution({ width: video.videoWidth, height: video.videoHeight });
    }
    appendLog(
      'info',
      `Video ready: ${roundedDur.toFixed(2)}s${
        video.videoWidth ? `, ${video.videoWidth}×${video.videoHeight}` : ''
      }`
    );
  };

  const startSeconds = useMemo(() => {
    const p = parseFloat(startInput);
    return Number.isFinite(p) ? p : NaN;
  }, [startInput]);

  const endSeconds = useMemo(() => {
    const p = parseFloat(endInput);
    return Number.isFinite(p) ? p : NaN;
  }, [endInput]);

  // Throttled playhead sync (~10Hz) so playback never causes UI scroll lag
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !sourceUrl) return;

    const handleTimeUpdate = () => {
      const t = video.currentTime;
      if (isPlayingSegment && !Number.isNaN(endSeconds) && t >= endSeconds) {
        video.pause();
        video.currentTime = endSeconds;
        setCurrentTime(endSeconds);
        setIsPlayingSegment(false);
        return;
      }
      const now = performance.now();
      if (now - lastTimeFlushRef.current >= 100) {
        lastTimeFlushRef.current = now;
        setCurrentTime(t);
      }
    };

    const handlePauseOrEnded = () => {
      setIsPlayingSegment(false);
      setCurrentTime(video.currentTime);
    };

    video.addEventListener('timeupdate', handleTimeUpdate);
    video.addEventListener('pause', handlePauseOrEnded);
    video.addEventListener('ended', handlePauseOrEnded);
    return () => {
      video.removeEventListener('timeupdate', handleTimeUpdate);
      video.removeEventListener('pause', handlePauseOrEnded);
      video.removeEventListener('ended', handlePauseOrEnded);
    };
  }, [endSeconds, isPlayingSegment, sourceUrl]);

  const validationError = useMemo(() => {
    if (!selectedFile) return null;
    if (Number.isNaN(startSeconds) || Number.isNaN(endSeconds)) {
      return 'Enter valid numeric values for Start and End.';
    }
    if (startSeconds < 0) return 'Start time cannot be negative.';
    if (duration > 0 && endSeconds > duration + 0.05) {
      return `End time cannot exceed video duration (${duration.toFixed(2)}s).`;
    }
    if (endSeconds <= startSeconds) return 'End time must be greater than Start time.';
    return null;
  }, [duration, endSeconds, selectedFile, startSeconds]);

  const clipDuration = useMemo(() => {
    if (Number.isNaN(startSeconds) || Number.isNaN(endSeconds) || endSeconds <= startSeconds) {
      return 0;
    }
    return roundSeconds(endSeconds - startSeconds);
  }, [endSeconds, startSeconds]);

  const seekPreview = useCallback(
    (targetTime: number) => {
      const video = videoRef.current;
      if (!video || !Number.isFinite(targetTime)) return;
      const clamped = clamp(targetTime, 0, duration > 0 ? duration : targetTime);
      video.currentTime = clamped;
      setCurrentTime(clamped);
    },
    [duration]
  );

  const handleTogglePlaySegment = useCallback(() => {
    const video = videoRef.current;
    if (!video || Number.isNaN(startSeconds) || Number.isNaN(endSeconds)) return;
    if (isPlayingSegment) {
      video.pause();
      setIsPlayingSegment(false);
      return;
    }
    if (video.currentTime < startSeconds || video.currentTime >= endSeconds - 0.05) {
      video.currentTime = startSeconds;
      setCurrentTime(startSeconds);
    }
    setIsPlayingSegment(true);
    void video.play();
  }, [endSeconds, isPlayingSegment, startSeconds]);

  const adjustStart = (delta: number) => {
    const base = Number.isNaN(startSeconds) ? 0 : startSeconds;
    const next = roundSeconds(clamp(base + delta, 0, duration > 0 ? duration : Infinity));
    setStartInput(String(next));
    seekPreview(next);
  };

  const adjustEnd = (delta: number) => {
    const base = Number.isNaN(endSeconds) ? duration : endSeconds;
    const next = roundSeconds(clamp(base + delta, 0, duration > 0 ? duration : Infinity));
    setEndInput(String(next));
    seekPreview(next);
  };

  const handleSaveManualClip = useCallback(() => {
    if (!selectedFile || validationError || clipDuration <= 0 || saveClipCommitBusyRef.current) {
      return;
    }
    const safeStart = roundSeconds(clamp(startSeconds, 0, duration > 0 ? duration : startSeconds));
    const safeEnd = roundSeconds(duration > 0 ? clamp(endSeconds, 0, duration) : endSeconds);
    const dedupKey = buildClipDedupKey(safeStart, safeEnd, defaultExportSettings.framingMode);
    const now = Date.now();

    // Prevent accidental double-click duplicates within a short window
    if (
      saveClipLockRef.current &&
      saveClipLockRef.current.key === dedupKey &&
      now - saveClipLockRef.current.at < 1500
    ) {
      return;
    }

    // Deduplicate against already saved clips with the same rounded (startSec, endSec, framingMode)
    const existing = generatedClipsRef.current.find(
      (c) =>
        buildClipDedupKey(c.startSec, c.endSec, getClipFramingModeForKey(c)) === dedupKey
    );
    if (existing) {
      saveClipLockRef.current = { key: dedupKey, at: now };
      setEditingClipId(existing.id);
      setStatusMessage(`"${existing.title}" is already saved — opened existing clip`);
      return;
    }

    saveClipCommitBusyRef.current = true;
    saveClipLockRef.current = { key: dedupKey, at: now };
    setIsSavingManualClip(true);

    const clip: GeneratedClip = {
      id: `clip-man-${now}-${Math.floor(Math.random() * 1000)}`,
      title: `Clip (${safeStart.toFixed(1)}s–${safeEnd.toFixed(1)}s)`,
      startSec: safeStart,
      endSec: safeEnd,
      settings: {
        ...defaultExportSettings,
        framingSegments: fitSegmentsToTrimRange(
          [],
          safeStart,
          safeEnd,
          defaultExportSettings.focusX,
          defaultExportSettings.framingMode
        ),
      },
      captions: [],
      burnCaptions: true,
      insertions: [],
      insertionPlacement: 'after',
      duckUnderlyingAudio: false,
      source: 'manual',
      createdAt: now,
    };
    setGeneratedClips((prev) => {
      if (
        prev.some(
          (c) =>
            buildClipDedupKey(c.startSec, c.endSec, getClipFramingModeForKey(c)) === dedupKey
        )
      ) {
        return prev;
      }
      return [clip, ...prev];
    });
    setEditingClipId(clip.id);
    setStatusMessage(`Created "${clip.title}" — edit in drawer or export`);
    window.setTimeout(() => {
      saveClipCommitBusyRef.current = false;
      setIsSavingManualClip(false);
    }, 500);
  }, [clipDuration, defaultExportSettings, duration, endSeconds, selectedFile, setStatusMessage, startSeconds, validationError]);

  const handlePrivacyModeChange = useCallback((nextMode: PrivacyMode) => {
    setPrivacyMode(nextMode);
    setDefaultExportSettings((prev) => {
      if (nextMode === 'local-only') {
        if (prev.resolution === '1080p') {
          return {
            ...prev,
            resolution: '720p',
            quality: prev.quality === 'medium' ? 'low' : prev.quality,
          };
        }
        return prev;
      }
      if (prev.resolution === '720p' && prev.quality === 'low' && prev.aspectRatio === '9:16') {
        return {
          ...prev,
          resolution: '1080p',
          quality: 'medium',
        };
      }
      return prev;
    });
    try {
      localStorage.setItem('clipcut_privacy_mode_v1', nextMode);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const handleSaveBackendSettings = useCallback((next: BackendSettings) => {
    setBackendSettings(next);
    saveBackendSettings(next);
  }, []);

  const showLocalSizeWarning =
    effectiveLocalOnly &&
    Boolean(
      selectedFile &&
        (selectedFile.size > LOCAL_ONLY_SIZE_WARN_BYTES || duration > LOCAL_ONLY_DURATION_WARN_SEC)
    );

  const isCloudJobActive =
    isUploadingCloud || Boolean(activeCloudJob && !isTerminalJobStage(activeCloudJob.stage));

  const handleCancelCloudJob = useCallback(() => {
    cloudJobAbortRef.current?.abort();
    if (activeCloudJob && activeCloudJobBaseUrl && !isTerminalJobStage(activeCloudJob.stage)) {
      void cancelJob({ baseUrl: activeCloudJobBaseUrl, jobId: activeCloudJob.id });
    }
  }, [activeCloudJob, activeCloudJobBaseUrl]);

  const handlePurgeCloudArtifacts = useCallback(async () => {
    if (!activeCloudJob || !activeCloudJobBaseUrl || isPurgingArtifacts) return;
    setIsPurgingArtifacts(true);
    try {
      const res = await purgeJobArtifacts({
        baseUrl: activeCloudJobBaseUrl,
        jobId: activeCloudJob.id,
      });
      setActiveCloudJob((prev) =>
        prev && prev.id === activeCloudJob.id ? { ...prev, artifactsPurged: true, outputUrl: undefined } : prev
      );
      appendLog('success', `[purge] ${res.message}`);
      setStatusMessage('Cloud artifacts purged');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Strict Purge failed.';
      appendLog('error', `[purge] ${msg}`);
      setStatusMessage(msg);
    } finally {
      setIsPurgingArtifacts(false);
    }
  }, [activeCloudJob, activeCloudJobBaseUrl, appendLog, isPurgingArtifacts, setStatusMessage]);

  const runCloudOrHelperExport = useCallback(
    async (clip: GeneratedClip, file: File): Promise<ClipResult | null> => {
      if (!endpointInfo.baseUrl || !endpointInfo.configured) {
        appendLog('info', 'Backend not configured — running Local Only.');
        return null;
      }
      if (uiExportMutexRef.current || isProcessingBatch || isRendering || isCloudJobActive) {
        setStatusMessage('Another export is already in progress — wait or cancel first');
        return null;
      }

      const baseUrl = endpointInfo.baseUrl;
      const targetRevision = Math.max(1, Math.floor(clip.renderRevision ?? 1));
      const shotPlan = buildShotPlanFromClip(clip, targetRevision);
      const manifest = {
        ...buildClipManifest(clip),
        shotPlan,
      };
      const idempotencyKey = buildManifestIdempotencyKey(manifest, buildSourceId(file));

      uiExportMutexRef.current = true;
      const controller = new AbortController();
      cloudJobAbortRef.current = controller;
      setActiveCloudJob(null);
      setActiveCloudJobBaseUrl(baseUrl);
      setIsUploadingCloud(true);
      setCloudUploadPct(0);
      setCloudUploadDetail('Preparing multipart upload...');

      appendLog(
        'info',
        `[${privacyMode}] Starting ShotPlan rev-${shotPlan.renderRevision} (keepOverride=${shotPlan.keepOverride ? 'true' : 'false'}, ${shotPlan.shots.length} shot, ${manifest.captions.length} cap, key=${idempotencyKey})`
      );

      try {
        const { sourceKey } = await uploadSourceMultipart({
          baseUrl,
          file,
          privacyMode,
          signal: controller.signal,
          onProgress: (pct, detail) => {
            setCloudUploadPct(pct);
            setCloudUploadDetail(detail);
            setStatusMessage(detail);
          },
        });
        setIsUploadingCloud(false);

        const created = await createJob({
          baseUrl,
          idempotencyKey,
          privacyMode,
          sourceKey,
          manifest,
          keepOverride: shotPlan.keepOverride,
          shotPlan,
          shots: shotPlan.shots,
          signal: controller.signal,
        });
        setActiveCloudJob(created);
        appendLog(
          'info',
          `[job:${created.id}] stage=${created.stage} rev-${created.renderRevision ?? shotPlan.renderRevision} (${created.progress}%)`
        );

        let lastLoggedStage = created.stage;
        let lastLoggedPct = created.progress;
        const finalJob = await pollJobUntilComplete({
          baseUrl,
          jobId: created.id,
          signal: controller.signal,
          onUpdate: (job) => {
            setActiveCloudJob(job);
            if (job.stage !== lastLoggedStage || Math.abs(job.progress - lastLoggedPct) >= 20) {
              lastLoggedStage = job.stage;
              lastLoggedPct = job.progress;
              appendLog(
                job.stage === 'failed'
                  ? 'error'
                  : job.stage === 'completed'
                    ? 'success'
                    : 'info',
                `[job:${job.id}] stage=${job.stage} (${job.progress}%)${job.message ? ` — ${job.message}` : ''}${job.error ? ` — ${job.error}` : ''}`
              );
            }
            setStatusMessage(
              job.stage === 'completed'
                ? 'Cloud export completed'
                : job.stage === 'failed'
                  ? job.error || 'Cloud export failed'
                  : job.stage === 'cancelled'
                    ? 'Cloud export cancelled'
                    : `Cloud job: ${job.stage} (${job.progress}%)`
            );
          },
        });

        if (finalJob.stage === 'completed' && finalJob.outputUrl) {
          const completedRev = finalJob.renderRevision ?? shotPlan.renderRevision;
          const result: ClipResult = {
            url: finalJob.outputUrl,
            filename:
              finalJob.outputFilename || `${clip.id}-rev-${completedRev}.${manifest.framing.format}`,
            size: finalJob.outputSizeBytes ?? 0,
            duration: finalJob.outputDurationSec ?? manifest.totalDurationSec,
            format: manifest.framing.format,
            renderRevision: completedRev,
            renderEngine: 'worker',
            ...(finalJob.encoderUsed ? { encoderUsed: finalJob.encoderUsed } : {}),
          };
          if (finalJob.purgedRevisionsCount || finalJob.encoderUsed || finalJob.analyzerBackend) {
            appendLog(
              'success',
              `[worker:rev-${completedRev}] encoder=${finalJob.encoderUsed ?? 'auto'} · intel=${finalJob.analyzerBackend ?? 'heuristic'}${finalJob.loudnessNormalized ? ' · -14LUFS' : ''}${finalJob.purgedRevisionsCount ? ` · cleaned ${finalJob.purgedRevisionsCount} old rev` : ''}`
            );
          }
          return result;
        }
        return null;
      } catch (err) {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          appendLog('info', `[${privacyMode}] Upload/job cancelled by user.`);
          setStatusMessage('Cloud export cancelled');
        } else {
          const msg = err instanceof Error ? err.message : 'Cloud render failed.';
          appendLog('error', `[${privacyMode}] ${msg}`);
          setStatusMessage(msg);
        }
        return null;
      } finally {
        setIsUploadingCloud(false);
        setCloudUploadDetail('');
        if (cloudJobAbortRef.current === controller) {
          cloudJobAbortRef.current = null;
        }
        uiExportMutexRef.current = false;
      }
    },
    [appendLog, endpointInfo.baseUrl, endpointInfo.configured, isCloudJobActive, isProcessingBatch, isRendering, privacyMode, setStatusMessage]
  );

  const handleQuickCutExport = async () => {
    if (!selectedFile || validationError || isRendering || isLoadingCore || isLoadingSource || isCloudJobActive) return;
    const safeStart = roundSeconds(clamp(startSeconds, 0, duration > 0 ? duration : startSeconds));
    const safeEnd = roundSeconds(duration > 0 ? clamp(endSeconds, 0, duration) : endSeconds);
    const dedupKey = buildClipDedupKey(safeStart, safeEnd, defaultExportSettings.framingMode);
    const tempClip: GeneratedClip = {
      id: `clip-cut-${Date.now()}`,
      title: `Cut (${safeStart.toFixed(1)}s–${safeEnd.toFixed(1)}s)`,
      startSec: safeStart,
      endSec: safeEnd,
      settings: {
        ...defaultExportSettings,
        framingSegments: fitSegmentsToTrimRange(
          [],
          safeStart,
          safeEnd,
          defaultExportSettings.focusX,
          defaultExportSettings.framingMode
        ),
      },
      captions: [],
      burnCaptions: true,
      insertions: [],
      insertionPlacement: 'after',
      duckUnderlyingAudio: false,
      source: 'manual',
      createdAt: Date.now(),
    };
    const manifest = buildClipManifest(tempClip);

    let res: ClipResult | null = null;
    if (isCloudReady) {
      res = await runCloudOrHelperExport(tempClip, selectedFile);
    } else {
      const clipDurSec = Math.max(0, safeEnd - safeStart);
      if (isCloudModeSelected && !endpointInfo.configured) {
        appendLog('info', 'Backend not configured — running Local Only.');
      } else if (clipDurSec >= 60) {
        appendLog(
          'info',
          `Tip: Long clip (${Math.round(clipDurSec)}s) — switch to Cloud or Local Helper for faster exports.`
        );
      }
      const localRes = await clipVideo(selectedFile, safeStart, safeEnd, defaultExportSettings, {
        sourceWidth: resolution?.width,
        sourceHeight: resolution?.height,
        manifest,
      });
      res = localRes ? { ...localRes, renderEngine: 'local' } : null;
    }

    if (res) {
      const clip: GeneratedClip = applyExportResultToClip(tempClip, res);
      setGeneratedClips((prev) => {
        const existingIdx = prev.findIndex(
          (c) =>
            buildClipDedupKey(c.startSec, c.endSec, getClipFramingModeForKey(c)) === dedupKey
        );
        if (existingIdx >= 0) {
          return prev.map((c, idx) =>
            idx === existingIdx ? applyExportResultToClip(c, res!) : c
          );
        }
        return [clip, ...prev];
      });
    }
  };

  const runGeminiAnalysis = useCallback(
    async (task: 'moments' | 'auto-clips') => {
      if (!selectedFile || !sourceUrl || duration <= 0 || isLoadingSource || analyzingTask !== null) {
        return;
      }
      setMomentsError(null);
      setRetryStatusMessage(null);
      setAnalyzingTask(task);
      setStatusMessage(
        task === 'auto-clips'
          ? `Generating ~${autoClipDuration}s clips with Gemini...`
          : 'Analyzing video with Gemini...'
      );
      appendLog(
        'info',
        task === 'auto-clips'
          ? `Starting Auto-Generate (~${autoClipDuration}s clips, max 20)...`
          : 'Starting AI key moment analysis...'
      );

      try {
        const result = await analyzeVideoMoments({
          file: selectedFile,
          sourceUrl,
          durationSec: duration,
          task,
          momentCount,
          targetClipDurationSec: autoClipDuration,
          focusPrompt: momentFocusPrompt,
          customApiKey: geminiApiKey,
          onStatus: (msg) => {
            setStatusMessage(msg);
            appendLog('info', msg);
          },
          onRetryStatus: setRetryStatusMessage,
          onProgressText: setStatusMessage,
        });
        setMoments(result.moments);
        setActiveMomentIndex(null);
        setSelectedMomentIndices([]);
        if (result.moments.length > 0) {
          const created = dedupeGeneratedClips(
            result.moments.map((m, idx) =>
              momentToGeneratedClip(m, idx, duration, defaultExportSettings, 'ai')
            )
          );
          setGeneratedClips(created);
          setStatusMessage(
            `Ready: ${created.length} generated clips — click any clip to edit`
          );
          appendLog(
            'success',
            `Generated ${created.length} clips${result.modelUsed ? ` via ${result.modelUsed}` : ''}.`
          );
        } else {
          setMomentsError('Gemini did not detect distinct clips for this video.');
          setStatusMessage('No moments detected');
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to analyze video moments.';
        setMomentsError(message);
        setStatusMessage(`Analysis failed — use local ~${autoClipDuration}s fallback or retry`);
        appendLog('error', message);
      } finally {
        setAnalyzingTask(null);
        setRetryStatusMessage(null);
      }
    },
    [
      analyzingTask,
      appendLog,
      autoClipDuration,
      defaultExportSettings,
      duration,
      geminiApiKey,
      isLoadingSource,
      momentCount,
      momentFocusPrompt,
      selectedFile,
      setStatusMessage,
      sourceUrl,
    ]
  );

  const handleGenerateLocalClips = useCallback(() => {
    if (!selectedFile || duration <= 0 || isLoadingSource) return;
    const localClips = generateLocal30sClips(duration, skipLocalEdges, autoClipDuration);
    setMoments(localClips);
    setMomentsError(null);
    setRetryStatusMessage(null);
    setActiveMomentIndex(null);
    setSelectedMomentIndices([]);
    if (localClips.length > 0) {
      const created = dedupeGeneratedClips(
        localClips.map((m, idx) =>
          momentToGeneratedClip(m, idx, duration, defaultExportSettings, 'local')
        )
      );
      setGeneratedClips(created);
      setStatusMessage(`Generated ${created.length} local ~${autoClipDuration}s clips`);
      appendLog('success', `Generated ${created.length} local ~${autoClipDuration}s clips.`);
    }
  }, [
    appendLog,
    autoClipDuration,
    defaultExportSettings,
    duration,
    isLoadingSource,
    selectedFile,
    setStatusMessage,
    skipLocalEdges,
  ]);

  const handleSelectMoment = useCallback(
    (moment: VideoMoment, index: number) => {
      const maxBound = duration > 0 ? duration : moment.endSec;
      const nextStart = roundSeconds(clamp(moment.startSec, 0, Math.max(0, maxBound - 0.1)));
      const nextEnd = roundSeconds(clamp(moment.endSec, Math.min(maxBound, nextStart + 0.1), maxBound));
      setStartInput(String(nextStart));
      setEndInput(String(nextEnd));
      setActiveMomentIndex(index);
      seekPreview(nextStart);
      const existing = generatedClipsRef.current.find(
        (c) => Math.abs(c.startSec - nextStart) < 0.2 && Math.abs(c.endSec - nextEnd) < 0.2
      );
      if (existing) {
        setEditingClipId(existing.id);
      }
    },
    [duration, seekPreview]
  );

  const enqueueClipObject = useCallback(
    (clip: GeneratedClip) => {
      const hasInsertions = clip.insertions.length > 0;
      const spliced = hasInsertions ? buildSplicedSequenceForClip(clip) : null;
      const updatedFields = {
        clipId: clip.id,
        title: clip.title,
        startSec: spliced ? 0 : clip.startSec,
        endSec: spliced ? spliced.totalDuration : clip.endSec,
        settingsSnapshot: { ...clip.settings },
        sequenceItems: spliced ? spliced.items : undefined,
        insertionPlacement: clip.insertionPlacement,
        duckUnderlyingAudio: clip.duckUnderlyingAudio,
        captions: clip.captions.length > 0 ? [...clip.captions] : undefined,
        burnCaptions: clip.burnCaptions,
        captionsAreAssembled: Boolean(clip.captionsAreAssembled),
        trimIntroSec: clip.trimIntroSec,
        captionsOffsetAppliedSec: clip.captionsOffsetAppliedSec,
        captionStyle: clip.captionStyle,
        isOutdated: false,
      };

      const existing = batchQueueRef.current.find((q) => q.clipId === clip.id);
      if (existing) {
        if (existing.status === 'rendering') {
          setStatusMessage(`"${clip.title}" is already rendering in the queue`);
          return;
        }
        if (existing.result?.url) {
          URL.revokeObjectURL(existing.result.url);
        }
        setBatchQueue((prev) =>
          prev.map((q) =>
            q.id === existing.id
              ? {
                  ...q,
                  ...updatedFields,
                  status: 'pending',
                  progress: 0,
                  error: undefined,
                  result: undefined,
                }
              : q
          )
        );
        setStatusMessage(`Updated "${clip.title}" in Batch Export Queue`);
        return;
      }

      const queueItem: BatchQueueItem = {
        id: `q-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        ...updatedFields,
        status: 'pending',
        progress: 0,
      };
      setBatchQueue((prev) => [...prev, queueItem]);
      setStatusMessage(`Added "${clip.title}" to Batch Export Queue`);
    },
    [setStatusMessage]
  );

  const enqueueMomentIndices = useCallback(
    (indices: number[]) => {
      if (indices.length === 0 || queueAllLockRef.current) return;
      queueAllLockRef.current = true;
      setIsQueuingAll(true);

      const existingClipIds = new Set(
        batchQueueRef.current.map((q) => q.clipId).filter((id): id is string => Boolean(id))
      );
      const newItems: BatchQueueItem[] = [];
      let skippedCount = 0;
      const now = Date.now();

      for (const idx of indices) {
        const m = moments[idx];
        if (!m) continue;
        const matchedClip =
          generatedClipsRef.current.find(
            (c) =>
              Math.abs(c.startSec - m.startSec) < 0.2 && Math.abs(c.endSec - m.endSec) < 0.2
          ) ?? momentToGeneratedClip(m, idx, duration, defaultExportSettings, 'ai');
        if (existingClipIds.has(matchedClip.id)) {
          skippedCount++;
          continue;
        }
        existingClipIds.add(matchedClip.id);
        const hasInsertions = matchedClip.insertions.length > 0;
        const spliced = hasInsertions ? buildSplicedSequenceForClip(matchedClip) : null;
        newItems.push({
          id: `q-${now}-${idx}-${Math.floor(Math.random() * 1000)}`,
          clipId: matchedClip.id,
          title: matchedClip.title,
          startSec: spliced ? 0 : matchedClip.startSec,
          endSec: spliced ? spliced.totalDuration : matchedClip.endSec,
          settingsSnapshot: { ...matchedClip.settings },
          sequenceItems: spliced ? spliced.items : undefined,
          insertionPlacement: matchedClip.insertionPlacement,
          duckUnderlyingAudio: matchedClip.duckUnderlyingAudio,
          captions: matchedClip.captions.length > 0 ? [...matchedClip.captions] : undefined,
          burnCaptions: matchedClip.burnCaptions,
          captionsAreAssembled: Boolean(matchedClip.captionsAreAssembled),
          trimIntroSec: matchedClip.trimIntroSec,
          captionsOffsetAppliedSec: matchedClip.captionsOffsetAppliedSec,
          captionStyle: matchedClip.captionStyle,
          status: 'pending',
          progress: 0,
        });
      }

      startTransition(() => {
        if (newItems.length > 0) {
          setBatchQueue((prev) => [...prev, ...newItems]);
          setSelectedMomentIndices([]);
          setStatusMessage(
            skippedCount > 0
              ? `Queued ${newItems.length} clip(s) in one pass (${skippedCount} already queued)`
              : `Queued ${newItems.length} clip(s) in Batch Export Queue`
          );
        } else if (skippedCount > 0) {
          setSelectedMomentIndices([]);
          setStatusMessage(`All ${skippedCount} selected clip(s) are already in the queue`);
        }
        setIsQueuingAll(false);
        queueAllLockRef.current = false;
      });
    },
    [defaultExportSettings, duration, moments, setStatusMessage]
  );

  const handleQueueUnrenderedClips = useCallback(() => {
    if (queueAllLockRef.current) return;
    queueAllLockRef.current = true;
    setIsQueuingAll(true);

    const existingClipIds = new Set(
      batchQueueRef.current.map((q) => q.clipId).filter((id): id is string => Boolean(id))
    );
    const now = Date.now();
    const newItems: BatchQueueItem[] = [];
    let alreadyQueued = 0;

    for (let idx = 0; idx < generatedClipsRef.current.length; idx++) {
      const clip = generatedClipsRef.current[idx];
      if (isClipRenderCurrent(clip)) continue;
      if (existingClipIds.has(clip.id)) {
        alreadyQueued++;
        continue;
      }
      existingClipIds.add(clip.id);
      const hasInsertions = clip.insertions.length > 0;
      const spliced = hasInsertions ? buildSplicedSequenceForClip(clip) : null;
      newItems.push({
        id: `q-unr-${now}-${idx}-${Math.floor(Math.random() * 1000)}`,
        clipId: clip.id,
        title: clip.title,
        startSec: spliced ? 0 : clip.startSec,
        endSec: spliced ? spliced.totalDuration : clip.endSec,
        settingsSnapshot: { ...clip.settings },
        sequenceItems: spliced ? spliced.items : undefined,
        insertionPlacement: clip.insertionPlacement,
        duckUnderlyingAudio: clip.duckUnderlyingAudio,
        captions: clip.captions.length > 0 ? [...clip.captions] : undefined,
        burnCaptions: clip.burnCaptions,
        captionsAreAssembled: Boolean(clip.captionsAreAssembled),
        trimIntroSec: clip.trimIntroSec,
        captionsOffsetAppliedSec: clip.captionsOffsetAppliedSec,
        captionStyle: clip.captionStyle,
        status: 'pending',
        progress: 0,
      });
    }

    startTransition(() => {
      if (newItems.length > 0) {
        setBatchQueue((prev) => [...prev, ...newItems]);
        setStatusMessage(
          alreadyQueued > 0
            ? `Added ${newItems.length} clip(s) to export queue (${alreadyQueued} already waiting)`
            : `Added ${newItems.length} clip(s) to export queue`
        );
      } else {
        setStatusMessage(
          alreadyQueued > 0
            ? `All ${alreadyQueued} clip(s) needing export are already waiting in the queue`
            : 'All clips are ready to download'
        );
      }
      setIsQueuingAll(false);
      queueAllLockRef.current = false;
    });
  }, [setStatusMessage]);

  const handleApplyStyleToAll = useCallback(
    (
      templateClip: GeneratedClip,
      respectOverrides: boolean,
      options?: { seedCaptionsFromOverlap?: boolean; queueReRender?: boolean }
    ) => {
      const tpl = extractClipStyleTemplate(templateClip);
      const prevById = new Map(generatedClipsRef.current.map((c) => [c.id, c]));
      const {
        nextClips: rawNextClips,
        updatedCount,
        skippedCount,
        seededClipCount,
        propagatedKeyframesCount,
      } = applyStyleTemplateToClips(
        generatedClipsRef.current,
        tpl,
        respectOverrides,
        options
      );
      if (updatedCount === 0) {
        const msg =
          skippedCount > 0
            ? `No clips updated (${skippedCount} protected by custom override)`
            : 'No other clips to apply style to';
        setStatusMessage(msg);
        setStyleApplyFeedback(msg);
        return;
      }

      const now = Date.now();
      const shouldQueueReRender = Boolean(options?.queueReRender);
      const clipsToQueue: GeneratedClip[] = [];
      let staleClearedCount = 0;
      let outdatedRemainingCount = 0;

      const nextClips = rawNextClips.map((clip) => {
        const prev = prevById.get(clip.id);
        if (!prev || prev === clip) return clip;

        const styleChanged = computeClipRenderSignature(prev) !== computeClipRenderSignature(clip);
        if (shouldQueueReRender && styleChanged) {
          const prevUrl = prev.outputUrl ?? prev.exportResult?.url;
          if (prevUrl) {
            scheduleRevokeStaleObjectUrl(prevUrl, undefined);
            staleClearedCount++;
          }
          const invalidated: GeneratedClip = {
            ...clip,
            exportResult: undefined,
            outputUrl: undefined,
            renderedSignature: undefined,
            updatedAt: now,
            renderRevision: (prev.renderRevision ?? 1) + 1,
            renderedRevision: prev.renderedRevision,
            isDirty: true,
          };
          clipsToQueue.push(invalidated);
          return invalidated;
        }

        if (styleChanged && prev.exportResult?.url) {
          outdatedRemainingCount++;
        }

        return {
          ...clip,
          updatedAt: styleChanged ? now : clip.updatedAt,
          renderRevision: styleChanged ? (prev.renderRevision ?? 1) + 1 : prev.renderRevision,
          renderedRevision: prev.renderedRevision,
          isDirty: styleChanged ? true : prev.isDirty,
        };
      });

      const updatedById = new Map(nextClips.map((c) => [c.id, c]));
      const queueById = new Map(clipsToQueue.map((c) => [c.id, c]));

      startTransition(() => {
        setLastStyledClipId(templateClip.id);
        setGeneratedClips(nextClips);

        // Single batched queue state update to prevent per-clip synchronous re-renders.
        setBatchQueue((prev) => {
          const existingClipIds = new Set<string>();
          const updatedExisting = prev.map((q) => {
            if (!q.clipId) return q;
            existingClipIds.add(q.clipId);
            if (q.status === 'rendering' || q.clipId === templateClip.id) return q;

            const requeueClip = queueById.get(q.clipId);
            if (requeueClip) {
              if (q.result?.url) {
                scheduleRevokeStaleObjectUrl(q.result.url, undefined);
              }
              const hasInsertions = requeueClip.insertions.length > 0;
              const spliced = hasInsertions ? buildSplicedSequenceForClip(requeueClip) : null;
              return {
                ...q,
                title: requeueClip.title,
                startSec: spliced ? 0 : requeueClip.startSec,
                endSec: spliced ? spliced.totalDuration : requeueClip.endSec,
                settingsSnapshot: { ...requeueClip.settings },
                sequenceItems: spliced ? spliced.items : undefined,
                insertionPlacement: requeueClip.insertionPlacement,
                duckUnderlyingAudio: requeueClip.duckUnderlyingAudio,
                captionStyle: requeueClip.captionStyle,
                captions: requeueClip.captions.length > 0 ? [...requeueClip.captions] : q.captions,
                burnCaptions: requeueClip.burnCaptions,
                captionsAreAssembled: Boolean(requeueClip.captionsAreAssembled),
                trimIntroSec: requeueClip.trimIntroSec,
                captionsOffsetAppliedSec: requeueClip.captionsOffsetAppliedSec,
                status: 'pending' as const,
                progress: 0,
                error: undefined,
                result: undefined,
                isOutdated: false,
              };
            }

            const match = updatedById.get(q.clipId);
            if (!match) return q;
            return {
              ...q,
              settingsSnapshot: { ...match.settings },
              captionStyle: match.captionStyle,
              captions: match.captions.length > 0 ? [...match.captions] : q.captions,
              trimIntroSec: match.trimIntroSec,
              captionsOffsetAppliedSec: match.captionsOffsetAppliedSec,
              isOutdated: Boolean(match.isDirty),
            };
          });

          if (!shouldQueueReRender || clipsToQueue.length === 0) {
            return updatedExisting;
          }

          const newItems: BatchQueueItem[] = [];
          for (let i = 0; i < clipsToQueue.length; i++) {
            const clip = clipsToQueue[i];
            if (existingClipIds.has(clip.id)) continue;
            const hasInsertions = clip.insertions.length > 0;
            const spliced = hasInsertions ? buildSplicedSequenceForClip(clip) : null;
            newItems.push({
              id: `q-style-${now}-${i}-${Math.floor(Math.random() * 1000)}`,
              clipId: clip.id,
              title: clip.title,
              startSec: spliced ? 0 : clip.startSec,
              endSec: spliced ? spliced.totalDuration : clip.endSec,
              settingsSnapshot: { ...clip.settings },
              sequenceItems: spliced ? spliced.items : undefined,
              insertionPlacement: clip.insertionPlacement,
              duckUnderlyingAudio: clip.duckUnderlyingAudio,
              captions: clip.captions.length > 0 ? [...clip.captions] : undefined,
              burnCaptions: clip.burnCaptions,
              captionsAreAssembled: Boolean(clip.captionsAreAssembled),
              trimIntroSec: clip.trimIntroSec,
              captionsOffsetAppliedSec: clip.captionsOffsetAppliedSec,
              captionStyle: clip.captionStyle,
              status: 'pending',
              progress: 0,
            });
          }

          return newItems.length > 0 ? [...updatedExisting, ...newItems] : updatedExisting;
        });
      });

      const seedPart = options?.seedCaptionsFromOverlap
        ? seededClipCount > 0
          ? ` · seeded captions into ${seededClipCount} overlapping clip(s)`
          : ' · No overlapping captions to seed — use Transcribe Uncaptioned'
        : '';
      const keyframePart =
        propagatedKeyframesCount > 0
          ? ` · propagated ${propagatedKeyframesCount} per-cut reframe keyframe(s)`
          : '';
      const queuePart = shouldQueueReRender
        ? clipsToQueue.length > 0
          ? ` · queued ${clipsToQueue.length} modified clip(s) for re-export` +
            (staleClearedCount > 0 ? ` (${staleClearedCount} previous export cleared)` : '')
          : ' · no visual changes needed re-export'
        : outdatedRemainingCount > 0
          ? ` · ${outdatedRemainingCount} clip(s) saved — Re-export to update`
          : '';
      const msg =
        skippedCount > 0
          ? `Applied style from "${templateClip.title}" to ${updatedCount} clip(s) (${skippedCount} override${skippedCount === 1 ? '' : 's'} kept intact)${keyframePart}${queuePart}${seedPart}`
          : `Applied style from "${templateClip.title}" to ${updatedCount} clip(s) (existing transcripts & cutaways preserved)${keyframePart}${queuePart}${seedPart}`;
      setStatusMessage(msg);
      if (options?.seedCaptionsFromOverlap && seededClipCount === 0) {
        setStyleApplyFeedback(
          'Style applied. No overlapping captions existed to copy — use Add Captions to generate captions for the remaining clips.'
        );
      } else if (shouldQueueReRender && clipsToQueue.length > 0) {
        setStyleApplyFeedback(
          `Style applied and ${clipsToQueue.length} clip${clipsToQueue.length === 1 ? '' : 's'} added to the Export Queue.`
        );
      } else if (!shouldQueueReRender && outdatedRemainingCount > 0) {
        setStyleApplyFeedback(
          `Style applied. ${outdatedRemainingCount} clip${outdatedRemainingCount === 1 ? ' has' : 's have'} saved edits — Re-export to update.`
        );
      } else {
        setStyleApplyFeedback(null);
      }
      appendLog('info', msg);
    },
    [appendLog, setStatusMessage]
  );

  const handleCancelBatchTranscribe = useCallback(() => {
    batchTranscribeAbortRef.current?.abort();
    batchTranscribeAbortRef.current = null;
    cancelAudioExtraction();
    setIsBatchTranscribing(false);
    setBatchTranscribeProgress('');
    setStatusMessage('Batch transcription canceled');
  }, [cancelAudioExtraction, setStatusMessage]);

  const handleTranscribeUncaptionedClips = useCallback(async () => {
    if (!selectedFile || isBatchTranscribing || isProcessingBatch || isRendering) return;
    const targets = generatedClipsRef.current.filter(
      (c) => !c.captionsAreAssembled && !c.captions.some((l) => l.text.trim().length > 0)
    );
    if (targets.length === 0) {
      setStatusMessage('All clips already have captions');
      return;
    }

    batchTranscribeAbortRef.current?.abort();
    const controller = new AbortController();
    batchTranscribeAbortRef.current = controller;
    setIsBatchTranscribing(true);

    // Pre-compute chunk ranges across ALL uncaptioned clips so we extract main audio ONCE.
    const clipPlans = targets.map((clip) => ({
      clip,
      clipDur: Math.max(0.5, clip.endSec - clip.startSec),
      ranges: splitRangeIntoTranscribeChunks(clip.startSec, clip.endSec, 90),
    }));
    const flatRanges: Array<{ startSec: number; endSec: number }> = [];
    const clipSliceOffsets: Array<{ start: number; count: number }> = [];
    for (const plan of clipPlans) {
      clipSliceOffsets.push({ start: flatRanges.length, count: plan.ranges.length });
      flatRanges.push(...plan.ranges);
    }

    const totalChunks = flatRanges.length;
    let completedClips = 0;
    let failedClips = 0;
    let completedChunksGlobal = 0;

    try {
      setBatchTranscribeProgress(
        totalChunks > 1
          ? `Preparing audio once for ${targets.length} clip(s) (${totalChunks} chunk(s))...`
          : 'Compressing audio...'
      );
      setStatusMessage(
        `Preparing compressed audio once for ${targets.length} uncaptioned clip(s)...`
      );

      const allBlobs = await extractAudioBatchSinglePass(selectedFile, flatRanges, {
        onStageChange: (label) => {
          if (!controller.signal.aborted) {
            setBatchTranscribeProgress(label);
          }
        },
        onChunkExtracted: (idx, total) => {
          if (!controller.signal.aborted && total > 1) {
            setBatchTranscribeProgress(`Prepared audio chunk ${idx + 1}/${total}`);
          }
        },
      });
      if (controller.signal.aborted) {
        setStatusMessage(`Batch transcription stopped (0/${targets.length} completed)`);
        return;
      }

      // Bounded parallel clip transcription — streams partial captions immediately onto clip cards.
      const clipConcurrency = Math.min(3, clipPlans.length);
      let nextPlanIdx = 0;

      const updateClipCaptionsLive = (clipId: string, yPos: CaptionStyleSettings['yPosition'], captions: CaptionLine[]) => {
        if (controller.signal.aborted || captions.length === 0) return;
        const styled = captions.map((line) => ({
          ...line,
          position: yPos,
        }));
        const updatedAt = Date.now();
        setGeneratedClips((prev) =>
          prev.map((c) => (c.id === clipId ? { ...c, captions: styled, updatedAt } : c))
        );
      };

      const runClipWorker = async () => {
        while (nextPlanIdx < clipPlans.length && !controller.signal.aborted) {
          const idx = nextPlanIdx++;
          const plan = clipPlans[idx];
          const offset = clipSliceOffsets[idx];
          const clipBlobs = allBlobs.slice(offset.start, offset.start + offset.count);
          const targetPos = plan.clip.captionStyle?.yPosition ?? 'below-video';
          let lastClipDoneChunks = 0;

          try {
            const res = await transcribeClipChunks({
              ranges: plan.ranges,
              initialBlobs: clipBlobs,
              clipStartSec: plan.clip.startSec,
              clipDurationSec: plan.clipDur,
              customApiKey: geminiApiKey,
              signal: controller.signal,
              concurrency: plan.ranges.length > 1 ? 2 : 1,
              extractSingleRange: (rs, re) => extractClipAudioWav(selectedFile, rs, re),
              onProgress: (label) => {
                if (!controller.signal.aborted) {
                  setBatchTranscribeProgress(
                    `Transcribing ${completedClips}/${targets.length} clip(s) · ${completedChunksGlobal}/${totalChunks} chunk(s) · ${label}`
                  );
                }
              },
              onPartialCaptions: (partial, info) => {
                const delta = Math.max(0, info.completedChunks - lastClipDoneChunks);
                if (delta > 0) {
                  lastClipDoneChunks = info.completedChunks;
                  completedChunksGlobal = Math.min(totalChunks, completedChunksGlobal + delta);
                }
                if (partial.length > 0) {
                  updateClipCaptionsLive(plan.clip.id, targetPos, partial);
                }
                if (!controller.signal.aborted) {
                  setBatchTranscribeProgress(
                    `Live captions: ${completedChunksGlobal}/${totalChunks} chunk(s) (${completedClips}/${targets.length} clip(s) done)`
                  );
                }
              },
            });
            if (controller.signal.aborted) break;

            if (res.captions.length > 0) {
              const styled = res.captions.map((line) => ({
                ...line,
                position: targetPos,
              }));
              const updatedAt = Date.now();
              setGeneratedClips((prev) =>
                prev.map((c) => (c.id === plan.clip.id ? { ...c, captions: styled, updatedAt } : c))
              );
              setBatchQueue((prev) =>
                prev.map((q) =>
                  q.clipId === plan.clip.id && q.status !== 'rendering'
                    ? { ...q, captions: styled }
                    : q
                )
              );
              completedClips++;
            }
          } catch (err) {
            if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
              break;
            }
            failedClips++;
            const msg = err instanceof Error ? err.message : 'Transcription failed';
            appendLog('error', `[${plan.clip.title}] ${msg}`);
          }
        }
      };

      setBatchTranscribeProgress(
        `Transcribing ${targets.length} clip(s) in parallel (${clipConcurrency} at a time)...`
      );
      await Promise.all(Array.from({ length: clipConcurrency }, () => runClipWorker()));

      if (controller.signal.aborted) {
        setStatusMessage(`Batch transcription stopped (${completedClips}/${targets.length} completed)`);
      } else {
        const msg =
          failedClips > 0
            ? `Transcribed ${completedClips}/${targets.length} clip(s) (${failedClips} failed — see logs)`
            : `Transcribed ${completedClips} uncaptioned clip(s)`;
        setStatusMessage(msg);
        appendLog(failedClips > 0 ? 'info' : 'success', msg);
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        setStatusMessage('Batch transcription canceled');
      } else {
        const msg = err instanceof Error ? err.message : 'Batch transcription failed';
        setStatusMessage(msg);
        appendLog('error', msg);
      }
    } finally {
      if (batchTranscribeAbortRef.current === controller) {
        batchTranscribeAbortRef.current = null;
      }
      setIsBatchTranscribing(false);
      setBatchTranscribeProgress('');
    }
  }, [
    appendLog,
    extractAudioBatchSinglePass,
    extractClipAudioWav,
    geminiApiKey,
    isBatchTranscribing,
    isProcessingBatch,
    isRendering,
    selectedFile,
    setStatusMessage,
  ]);

  const handleSaveEditedClip = useCallback((updated: GeneratedClip) => {
    const stamped: GeneratedClip = {
      ...updated,
      updatedAt: Date.now(),
    };
    const existing = generatedClipsRef.current.find((c) => c.id === stamped.id);
    const didChangeRender = Boolean(
      existing && computeClipRenderSignature(existing) !== computeClipRenderSignature(stamped)
    );
    setLastStyledClipId(stamped.id);
    setGeneratedClips((prev) =>
      prev.map((c) => {
        if (c.id !== stamped.id) return c;
        const changed = computeClipRenderSignature(c) !== computeClipRenderSignature(stamped);
        const currentRev = c.renderRevision ?? stamped.renderRevision ?? 1;
        return {
          ...stamped,
          renderRevision: changed ? currentRev + 1 : currentRev,
          renderedRevision: c.renderedRevision,
          isDirty: changed ? true : c.isDirty,
        };
      })
    );
    const hasInsertions = updated.insertions.length > 0;
    const spliced = hasInsertions ? buildSplicedSequenceForClip(updated) : null;
    setBatchQueue((prev) =>
      prev.map((q) =>
        q.clipId === updated.id && q.status !== 'rendering'
          ? {
              ...q,
              title: updated.title,
              startSec: spliced ? 0 : updated.startSec,
              endSec: spliced ? spliced.totalDuration : updated.endSec,
              settingsSnapshot: { ...updated.settings },
              sequenceItems: spliced ? spliced.items : undefined,
              insertionPlacement: updated.insertionPlacement,
              duckUnderlyingAudio: updated.duckUnderlyingAudio,
              captions: updated.captions.length > 0 ? [...updated.captions] : undefined,
              burnCaptions: updated.burnCaptions,
              captionsAreAssembled: Boolean(updated.captionsAreAssembled),
              trimIntroSec: updated.trimIntroSec,
              captionsOffsetAppliedSec: updated.captionsOffsetAppliedSec,
              captionStyle: updated.captionStyle,
              isOutdated: didChangeRender ? true : q.isOutdated,
            }
          : q
      )
    );
  }, []);

  const handleExportSingleEditedClip = useCallback(
    async (updated: GeneratedClip): Promise<ClipResult | null> => {
      if (!selectedFile) return null;
      if (isCloudReady) {
        const cloudRes = await runCloudOrHelperExport(updated, selectedFile);
        if (cloudRes) {
          setGeneratedClips((prev) =>
            prev.map((c) =>
              c.id === updated.id
                ? applyExportResultToClip({ ...c, ...updated }, cloudRes)
                : c
            )
          );
        }
        return cloudRes;
      }
      if (isCloudModeSelected && !endpointInfo.configured) {
        appendLog('info', 'Backend not configured — running Local Only.');
      }
      if (uiExportMutexRef.current || isProcessingBatch || isRendering || isCloudJobActive) {
        setStatusMessage('Another export is already in progress — wait or cancel first');
        return null;
      }
      uiExportMutexRef.current = true;
      try {
        const manifest = buildClipManifest(updated);
        let res: ClipResult | null = null;
        if (updated.insertions.length > 0) {
          const spliced = buildSplicedSequenceForClip(updated);
          res = (await exportSequence(
            spliced.items,
            slotsById,
            updated.settings,
            updated.duckUnderlyingAudio,
            spliced.assembledCaptions,
            updated.burnCaptions,
            updated.title,
            updated.captionStyle,
            manifest
          )) as ClipResult | null;
        } else {
          res = (await clipVideo(selectedFile, updated.startSec, updated.endSec, updated.settings, {
            captions: updated.captions,
            burnCaptions: updated.burnCaptions,
            captionStyle: updated.captionStyle,
            trimIntroSec: updated.trimIntroSec,
            captionsOffsetAppliedSec: updated.captionsOffsetAppliedSec,
            captionsAreAssembled: Boolean(updated.captionsAreAssembled),
            sourceWidth: resolution?.width,
            sourceHeight: resolution?.height,
            manifest,
          })) as ClipResult | null;
        }
        if (res) {
          setGeneratedClips((prev) =>
            prev.map((c) =>
              c.id === updated.id
                ? applyExportResultToClip({ ...c, ...updated }, res!)
                : c
            )
          );
        }
        return res;
      } finally {
        uiExportMutexRef.current = false;
      }
    },
    [
      appendLog,
      clipVideo,
      endpointInfo.configured,
      exportSequence,
      isCloudJobActive,
      isCloudModeSelected,
      isCloudReady,
      isProcessingBatch,
      isRendering,
      resolution,
      runCloudOrHelperExport,
      selectedFile,
      setStatusMessage,
      slotsById,
    ]
  );

  const handleStartBatchExport = useCallback(async () => {
    if (!selectedFile || isProcessingBatch || isRendering || isLoadingSource) return;
    const jobsToRun = batchQueueRef.current.filter(
      (item) => item.status === 'pending' || item.status === 'error'
    );
    if (jobsToRun.length === 0) return;

    const concurrency = getRecommendedBatchConcurrency(selectedFile.size, jobsToRun.length, true);
    claimedBatchIdsRef.current.clear();

    const controller = new AbortController();
    batchAbortRef.current = controller;
    setIsProcessingBatch(true);
    appendLog('info', `Starting sequential export of ${jobsToRun.length} queued clip(s)...`);

    const pullNextJob = (): BatchRenderJob | null => {
      const next = batchQueueRef.current.find(
        (item) =>
          (item.status === 'pending' || item.status === 'error') &&
          !claimedBatchIdsRef.current.has(item.id)
      );
      if (!next) return null;
      claimedBatchIdsRef.current.add(next.id);

      // Ensure pause-spliced sequences always pass remapped captions on the final assembled timeline
      if (next.sequenceItems && next.sequenceItems.length > 0 && !next.captionsAreAssembled) {
        const matchedClip = next.clipId
          ? generatedClipsRef.current.find((c) => c.id === next.clipId)
          : undefined;
        if (matchedClip && matchedClip.insertions.length > 0) {
          const spliced = buildSplicedSequenceForClip(matchedClip);
          const manifest = buildClipManifest(matchedClip);
          return {
            id: next.id,
            title: next.title,
            startSec: 0,
            endSec: spliced.totalDuration,
            settings: next.settingsSnapshot,
            sequenceItems: spliced.items,
            duckUnderlyingAudio: next.duckUnderlyingAudio,
            captions: spliced.assembledCaptions,
            burnCaptions: next.burnCaptions,
            captionStyle: next.captionStyle,
            captionsAreAssembled: true,
            expectedDurationSec: manifest.totalDurationSec,
          };
        }
      }

      const linkedClip = next.clipId
        ? generatedClipsRef.current.find((c) => c.id === next.clipId)
        : undefined;
      const expectedDurationSec = linkedClip
        ? buildClipManifest(linkedClip).totalDurationSec
        : Math.max(0.1, next.endSec - next.startSec);

      return {
        id: next.id,
        title: next.title,
        startSec: next.startSec,
        endSec: next.endSec,
        settings: next.settingsSnapshot,
        sequenceItems: next.sequenceItems,
        duckUnderlyingAudio: next.duckUnderlyingAudio,
        captions: next.captions,
        burnCaptions: next.burnCaptions,
        captionStyle: next.captionStyle,
        trimIntroSec: next.trimIntroSec ?? linkedClip?.trimIntroSec,
        captionsOffsetAppliedSec:
          next.captionsOffsetAppliedSec ?? linkedClip?.captionsOffsetAppliedSec,
        captionsAreAssembled: Boolean(
          next.captionsAreAssembled ?? linkedClip?.captionsAreAssembled
        ),
        expectedDurationSec,
      };
    };

    try {
      await runBatchPool({
        file: selectedFile,
        slotsById,
        concurrency,
        signal: controller.signal,
        pullNextJob,
        onJobStart: (jobId) => {
          setBatchQueue((prev) =>
            prev.map((item) =>
              item.id === jobId
                ? { ...item, status: 'rendering', progress: 0, error: undefined }
                : item
            )
          );
        },
        onJobProgress: (jobId, pct) => {
          setBatchQueue((prev) =>
            prev.map((item) => (item.id === jobId ? { ...item, progress: pct } : item))
          );
        },
        onJobSuccess: (jobId, result) => {
          claimedBatchIdsRef.current.delete(jobId);
          const matchedItem = batchQueueRef.current.find((q) => q.id === jobId);
          if (matchedItem?.clipId) {
            setGeneratedClips((clips) =>
              clips.map((c) =>
                c.id === matchedItem.clipId ? applyExportResultToClip(c, result) : c
              )
            );
          }
          setBatchQueue((prev) =>
            prev.map((item) =>
              item.id === jobId
                ? { ...item, status: 'done', progress: 100, result, isOutdated: false }
                : item
            )
          );
        },
        onJobError: (jobId, msg) => {
          claimedBatchIdsRef.current.delete(jobId);
          setBatchQueue((prev) =>
            prev.map((item) =>
              item.id === jobId ? { ...item, status: 'error', error: msg } : item
            )
          );
        },
        onJobAborted: (jobId) => {
          claimedBatchIdsRef.current.delete(jobId);
          setBatchQueue((prev) =>
            prev.map((item) =>
              item.id === jobId && item.status === 'rendering'
                ? { ...item, status: 'pending', progress: 0 }
                : item
            )
          );
        },
      });

      setStatusMessage(
        controller.signal.aborted ? 'Batch export canceled' : 'Batch export finished'
      );
    } finally {
      claimedBatchIdsRef.current.clear();
      if (batchAbortRef.current === controller) batchAbortRef.current = null;
      setIsProcessingBatch(false);
    }
  }, [appendLog, isLoadingSource, isProcessingBatch, isRendering, runBatchPool, selectedFile, setStatusMessage, slotsById]);

  const handleStopBatchExport = useCallback(() => {
    batchAbortRef.current?.abort();
    if (isRendering) {
      cancelActiveExport();
    }
  }, [cancelActiveExport, isRendering]);

  const executePairMerge = useCallback(
    async (clipA: GeneratedClip, clipB: GeneratedClip) => {
      if (!selectedFile) {
        setStatusMessage('Load a video before merging clips');
        return;
      }
      if (uiExportMutexRef.current || isProcessingBatch || isRendering) {
        setStatusMessage('Wait for the active export to finish before merging');
        return;
      }

      uiExportMutexRef.current = true;
      const mergedClip = buildMergedClipFromPair(clipA, clipB, defaultExportSettings);
      const queueId = `q-merge-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

      setGeneratedClips((prev) => [mergedClip, ...prev]);
      const queueEntry: BatchQueueItem = {
        id: queueId,
        clipId: mergedClip.id,
        title: mergedClip.title,
        startSec: 0,
        endSec: mergedClip.endSec,
        settingsSnapshot: { ...mergedClip.settings },
        sequenceItems: mergedClip.insertions,
        insertionPlacement: 'after',
        duckUnderlyingAudio: false,
        captions: mergedClip.captions.length > 0 ? [...mergedClip.captions] : undefined,
        burnCaptions: mergedClip.burnCaptions,
        captionsAreAssembled: true,
        captionStyle: mergedClip.captionStyle,
        status: 'rendering',
        progress: 5,
      };
      setBatchQueue((prev) => [...prev, queueEntry]);
      setStatusMessage(`Merging "${clipA.title}" + "${clipB.title}"...`);
      appendLog(
        'info',
        `Merging pair: "${clipA.title}" + "${clipB.title}" (${mergedClip.endSec.toFixed(1)}s, 30fps CFR, 48kHz stereo AAC)...`
      );

      try {
        const res = (await exportSequence(
          mergedClip.insertions,
          slotsById,
          mergedClip.settings,
          false,
          mergedClip.captions,
          mergedClip.burnCaptions,
          mergedClip.title,
          mergedClip.captionStyle
        )) as ClipResult | null;

        if (res) {
          setGeneratedClips((prev) =>
            prev.map((c) => (c.id === mergedClip.id ? applyExportResultToClip(c, res) : c))
          );
          setBatchQueue((prev) =>
            prev.map((q) =>
              q.id === queueId ? { ...q, status: 'done', progress: 100, result: res } : q
            )
          );
          setStatusMessage(`Merged clip ready — ${res.filename}`);
        } else {
          setBatchQueue((prev) =>
            prev.map((q) =>
              q.id === queueId
                ? { ...q, status: 'error', progress: 0, error: 'Merge canceled or failed.' }
                : q
            )
          );
        }
      } finally {
        uiExportMutexRef.current = false;
      }
    },
    [
      appendLog,
      defaultExportSettings,
      exportSequence,
      isProcessingBatch,
      isRendering,
      selectedFile,
      setStatusMessage,
      slotsById,
    ]
  );

  const handleMergeTwoGeneratedClips = useCallback(
    (clipIdA: string, clipIdB: string) => {
      const clipA = generatedClipsRef.current.find((c) => c.id === clipIdA);
      const clipB = generatedClipsRef.current.find((c) => c.id === clipIdB);
      if (!clipA || !clipB) return;
      void executePairMerge(clipA, clipB);
    },
    [executePairMerge]
  );

  const handleMergeTwoBatchItems = useCallback(
    (idA: string, idB: string) => {
      const itemA = batchQueueRef.current.find((q) => q.id === idA);
      const itemB = batchQueueRef.current.find((q) => q.id === idB);
      if (!itemA || !itemB) return;
      const clipA =
        (itemA.clipId && generatedClipsRef.current.find((c) => c.id === itemA.clipId)) ||
        queueItemToTempClip(itemA);
      const clipB =
        (itemB.clipId && generatedClipsRef.current.find((c) => c.id === itemB.clipId)) ||
        queueItemToTempClip(itemB);
      void executePairMerge(clipA, clipB);
    },
    [executePairMerge]
  );

  const handleEditQueueItem = useCallback(
    (item: BatchQueueItem) => {
      if (item.clipId && generatedClipsRef.current.some((c) => c.id === item.clipId)) {
        setEditingClipId(item.clipId);
        return;
      }
      const created = queueItemToTempClip(item);
      setGeneratedClips((prev) => [created, ...prev]);
      setEditingClipId(created.id);
    },
    []
  );

  const handleRemoveBatchItem = useCallback((id: string) => {
    setBatchQueue((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.result?.url) URL.revokeObjectURL(target.result.url);
      return prev.filter((item) => item.id !== id);
    });
  }, []);

  const handleClearBatchQueue = useCallback(() => {
    if (isProcessingBatch) return;
    setBatchQueue((prev) => {
      for (const item of prev) {
        if (item.result?.url) URL.revokeObjectURL(item.result.url);
      }
      return [];
    });
  }, [isProcessingBatch]);

  const handleRemoveGeneratedClip = useCallback((clipId: string) => {
    setGeneratedClips((prev) => {
      const target = prev.find((c) => c.id === clipId);
      if (target) {
        if (target.exportResult?.url) URL.revokeObjectURL(target.exportResult.url);
        for (const ins of target.insertions) {
          if (ins.kind === 'image' && ins.imageUrl) URL.revokeObjectURL(ins.imageUrl);
          if (ins.kind === 'video' && ins.sourceUrl) URL.revokeObjectURL(ins.sourceUrl);
        }
      }
      return prev.filter((c) => c.id !== clipId);
    });
    if (editingClipId === clipId) setEditingClipId(null);
  }, [editingClipId]);

  const handleClearGeneratedClips = useCallback(() => {
    setGeneratedClips((prev) => {
      for (const c of prev) {
        if (c.exportResult?.url) URL.revokeObjectURL(c.exportResult.url);
        for (const ins of c.insertions) {
          if (ins.kind === 'image' && ins.imageUrl) URL.revokeObjectURL(ins.imageUrl);
          if (ins.kind === 'video' && ins.sourceUrl) URL.revokeObjectURL(ins.sourceUrl);
        }
      }
      return [];
    });
    setEditingClipId(null);
  }, []);

  const handleAddClipToQueueById = useCallback(
    (clipId: string) => {
      const target = generatedClipsRef.current.find((c) => c.id === clipId);
      if (target) enqueueClipObject(target);
    },
    [enqueueClipObject]
  );

  const handleToggleMomentCheck = useCallback((idx: number) => {
    setSelectedMomentIndices((prev) =>
      prev.includes(idx) ? prev.filter((i) => i !== idx) : [...prev, idx]
    );
  }, []);

  const handleSelectAllMoments = useCallback(() => {
    setSelectedMomentIndices(moments.map((_, i) => i));
  }, [moments]);

  const handleClearMomentChecks = useCallback(() => {
    setSelectedMomentIndices([]);
  }, []);

  const handleQueueAllMoments = useCallback(() => {
    enqueueMomentIndices(moments.map((_, i) => i));
  }, [enqueueMomentIndices, moments]);

  const handleAddCheckedToQueue = useCallback(() => {
    enqueueMomentIndices(selectedMomentIndices);
  }, [enqueueMomentIndices, selectedMomentIndices]);

  const handleSaveRecentCaption = useCallback((text: string) => {
    setRecentCaptions(saveRecentCaption(text));
  }, []);

  const handleRemoveRecentCaption = useCallback((id: string) => {
    setRecentCaptions(removeRecentCaption(id));
  }, []);

  const handleClearRecentCaptions = useCallback(() => {
    setRecentCaptions(clearRecentCaptions());
  }, []);

  const formatLabel = defaultExportSettings.format.toUpperCase();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="max-w-5xl mx-auto px-6 h-14 flex items-center justify-between gap-6">
          {/* Zone 1: Brand wordmark */}
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            ClipCut
          </span>

          {/* Zone 2: Single Export Mode selector with plain tooltips */}
          <div
            className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 text-xs font-medium shrink-0"
            role="group"
            aria-label="Export Mode"
          >
            {(
              [
                {
                  id: 'local-only',
                  label: 'Browser',
                  icon: ShieldCheck,
                  title: 'Private — exports directly in your browser with no upload (defaults to fast 720p Draft)',
                },
                {
                  id: 'ephemeral-cloud',
                  label: 'Cloud',
                  icon: Cloud,
                  title: 'Faster — uploads temporarily to your cloud server for full HD 1080p exports',
                },
                {
                  id: 'local-helper',
                  label: 'Local Helper',
                  icon: Server,
                  title: 'Fastest — uses the desktop helper running on your computer',
                },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = privacyMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  title={opt.title}
                  onClick={() => handlePrivacyModeChange(opt.id)}
                  className={`inline-flex items-center gap-1.5 px-3 h-7 rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>

          {/* Zone 3: Collapsed Advanced / Logs drawer button */}
          <button
            type="button"
            onClick={() => setIsAdvancedDrawerOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 whitespace-nowrap shrink-0"
          >
            <Terminal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Advanced / Logs</span>
            <span className="sm:hidden">Logs</span>
          </button>
        </div>

        {(isCloudModeSelected && (!endpointInfo.configured || isCloudUnreachable)) ||
        showLocalSizeWarning ? (
          <div className="border-t border-amber-200 bg-amber-50/90">
            <div className="max-w-5xl mx-auto px-6 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
              <div className="flex flex-wrap items-center gap-3">
                {isCloudModeSelected && !endpointInfo.configured && (
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Info className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span>Export server not set up yet — running privately in your browser</span>
                  </span>
                )}
                {isCloudUnreachable && (
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span>
                      {privacyMode === 'local-helper' ? 'Local Helper' : 'Cloud'} could not be reached — running privately in your browser
                    </span>
                  </span>
                )}
                {showLocalSizeWarning && selectedFile && (
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span>
                      Large video ({formatBytes(selectedFile.size)}) — browser exports may take longer. Switch to Cloud or Local Helper for faster speeds.
                    </span>
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                {isCloudUnreachable && (
                  <button
                    type="button"
                    onClick={() => setHealthCheckNonce((n) => n + 1)}
                    className="font-semibold text-amber-950 underline hover:no-underline whitespace-nowrap"
                  >
                    Retry
                  </button>
                )}
                {isCloudModeSelected && (!endpointInfo.configured || isCloudUnreachable) && (
                  <button
                    type="button"
                    onClick={() => setIsBackendSettingsOpen(true)}
                    className="font-semibold text-amber-950 underline hover:no-underline whitespace-nowrap"
                  >
                    Set up server
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : null}
      </header>

      <main className="flex-1 w-full max-w-5xl mx-auto px-6 py-8 space-y-8">
        {/* Clean 3-Step Flow Navigation */}
        <nav
          aria-label="ClipCut workflow steps"
          className="flex items-center gap-2 border-b border-slate-200 pb-4 overflow-x-auto"
        >
          {(
            [
              { step: 1 as const, id: 'step-upload', label: '1. Upload & Pick Moment' },
              {
                step: 2 as const,
                id: 'step-review',
                label:
                  generatedClips.length > 0
                    ? `2. Review & Polish (${generatedClips.length})`
                    : '2. Review & Polish',
              },
              { step: 3 as const, id: 'step-export', label: '3. Export & Download' },
            ]
          ).map((item) => {
            const isCurrent = activeStep === item.step;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveStep(item.step);
                  document.getElementById(item.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
                className={`px-3.5 h-9 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  isCurrent
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* STEP 1: Upload & Pick Moment */}
        <div id="step-upload" className="scroll-mt-20 space-y-6">
        {/* Main Video Source & Quick Trim Controls */}
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <h1 className="text-xl font-semibold tracking-tight text-slate-900">
                Main Video
              </h1>
              {selectedFile ? (
                <p className="mt-1 text-sm text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
                  <span className="font-medium text-slate-700 truncate max-w-xs">
                    {selectedFile.name}
                  </span>
                  <span>·</span>
                  <span>{sourceOrigin === 'url' ? 'From URL' : 'Local file'}</span>
                  <span>·</span>
                  <span>{formatBytes(selectedFile.size)}</span>
                  {duration > 0 && (
                    <>
                      <span>·</span>
                      <span className="font-mono">{duration.toFixed(2)}s</span>
                    </>
                  )}
                  {resolution && (
                    <>
                      <span>·</span>
                      <span className="font-mono">
                        {resolution.width}×{resolution.height}
                      </span>
                    </>
                  )}
                </p>
              ) : (
                <p className="mt-1 text-sm text-slate-500">
                  Drop your Main Video or paste a direct video link to auto-generate clips and edit them post-generation.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isLoadingSource}
                onClick={() => setShowUrlBar((prev) => !prev)}
                className="inline-flex items-center gap-2 px-3.5 py-2 min-h-[40px] rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Link2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{showUrlBar ? 'Hide Link Input' : 'Paste Video Link'}</span>
              </button>

              <label
                htmlFor="video-file-input"
                className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Upload className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{selectedFile ? 'Replace Video' : 'Select Video File'}</span>
                <input
                  id="video-file-input"
                  type="file"
                  accept="video/*"
                  onChange={handleFileChange}
                  className="sr-only"
                />
              </label>
            </div>
          </div>

          {(showUrlBar || !sourceUrl) && (
            <form onSubmit={handleLoadFromUrl} className="space-y-2">
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <div className="relative flex-1">
                  <Link2 className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="url"
                    value={videoLinkInput}
                    disabled={isLoadingSource}
                    onChange={(e) => {
                      setVideoLinkInput(e.target.value);
                      if (sourceError) setSourceError(null);
                    }}
                    placeholder="Paste a direct video link (https://example.com/video.mp4)"
                    aria-label="Direct video URL"
                    className="w-full h-10 pl-10 pr-3.5 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                {isFetchingUrl ? (
                  <button
                    type="button"
                    onClick={() => urlAbortRef.current?.abort()}
                    className="inline-flex items-center justify-center gap-2 px-4 h-10 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-700 whitespace-nowrap"
                  >
                    <X className="w-4 h-4" />
                    <span>Cancel{urlFetchProgress !== null ? ` (${urlFetchProgress}%)` : ''}</span>
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={isLoadingSource || !videoLinkInput.trim()}
                    className="inline-flex items-center justify-center gap-2 px-4 h-10 rounded-lg bg-slate-900 text-sm font-medium text-white hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 whitespace-nowrap"
                  >
                    <span>Load Link</span>
                  </button>
                )}
              </div>
            </form>
          )}

          {sourceError && (
            <div className="p-3.5 rounded-lg border border-red-200 bg-red-50 text-sm text-red-700 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{sourceError}</span>
            </div>
          )}

          {sourceUrl ? (
            <div className="space-y-4">
              <div className="bg-zinc-950 rounded-lg overflow-hidden aspect-video flex items-center justify-center">
                <video
                  ref={videoRef}
                  src={sourceUrl}
                  controls
                  playsInline
                  preload="metadata"
                  onLoadedMetadata={handleLoadedMetadata}
                  className="w-full h-full object-contain"
                />
              </div>

              {duration > 0 && (
                <>
                  <VideoTimeline
                    duration={duration}
                    currentTime={currentTime}
                    startTime={Number.isNaN(startSeconds) ? 0 : startSeconds}
                    endTime={Number.isNaN(endSeconds) ? duration : endSeconds}
                    isPlayingSegment={isPlayingSegment}
                    disabled={isLoadingSource}
                    onStartChange={(next) => setStartInput(String(next))}
                    onEndChange={(next) => setEndInput(String(next))}
                    onSeek={seekPreview}
                    onTogglePlaySegment={handleTogglePlaySegment}
                  />

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <label htmlFor="start-seconds" className="font-semibold text-slate-800">
                          Start (s)
                        </label>
                        <button
                          type="button"
                          onClick={() => setStartInput(String(roundSeconds(currentTime)))}
                          className="font-medium text-blue-600 hover:text-blue-700"
                        >
                          Use playhead ({currentTime.toFixed(1)}s)
                        </button>
                      </div>
                      <input
                        id="start-seconds"
                        type="number"
                        step="0.1"
                        min={0}
                        max={duration}
                        value={startInput}
                        onChange={(e) => setStartInput(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm tabular-nums"
                      />
                      <div className="grid grid-cols-4 gap-1.5">
                        {QUICK_OFFSETS.map((off) => (
                          <button
                            key={`s-${off}`}
                            type="button"
                            onClick={() => adjustStart(off)}
                            className="h-8 rounded border border-slate-200 bg-slate-50 font-mono text-xs text-slate-700 hover:bg-slate-100"
                          >
                            {off > 0 ? `+${off}s` : `${off}s`}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <label htmlFor="end-seconds" className="font-semibold text-slate-800">
                          End (s)
                        </label>
                        <button
                          type="button"
                          onClick={() => setEndInput(String(roundSeconds(currentTime)))}
                          className="font-medium text-blue-600 hover:text-blue-700"
                        >
                          Use playhead ({currentTime.toFixed(1)}s)
                        </button>
                      </div>
                      <input
                        id="end-seconds"
                        type="number"
                        step="0.1"
                        min={0}
                        max={duration}
                        value={endInput}
                        onChange={(e) => setEndInput(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm tabular-nums"
                      />
                      <div className="grid grid-cols-4 gap-1.5">
                        {QUICK_OFFSETS.map((off) => (
                          <button
                            key={`e-${off}`}
                            type="button"
                            onClick={() => adjustEnd(off)}
                            className="h-8 rounded border border-slate-200 bg-slate-50 font-mono text-xs text-slate-700 hover:bg-slate-100"
                          >
                            {off > 0 ? `+${off}s` : `${off}s`}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                    <div className="text-xs text-slate-600 tabular-nums">
                      {validationError ? (
                        <span className="text-red-600 font-medium">{validationError}</span>
                      ) : (
                        <span>
                          Selection:{' '}
                          <strong className="font-mono text-slate-900">
                            {clipDuration.toFixed(1)}s
                          </strong>{' '}
                          ·{' '}
                          {defaultExportSettings.aspectRatio === 'original' &&
                          defaultExportSettings.resolution === 'original'
                            ? 'Fast stream-copy cut'
                            : `${defaultExportSettings.aspectRatio} ${formatLabel}`}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={Boolean(validationError) || clipDuration <= 0 || isSavingManualClip}
                        onClick={handleSaveManualClip}
                        className="inline-flex items-center gap-1.5 px-3.5 h-9 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{isSavingManualClip ? 'Saving...' : 'Save to Clips & Edit'}</span>
                      </button>

                      {isRendering ? (
                        <button
                          type="button"
                          disabled={isCanceling}
                          onClick={cancelActiveExport}
                          className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg border border-red-300 bg-white text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>{isCanceling ? 'Canceling...' : `Cancel (${progress}%)`}</span>
                        </button>
                      ) : isCloudJobActive ? (
                        <button
                          type="button"
                          onClick={handleCancelCloudJob}
                          className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg border border-red-300 bg-white text-xs font-semibold text-red-700 hover:bg-red-50 whitespace-nowrap"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>
                            {isUploadingCloud
                              ? `Cancel Upload (${cloudUploadPct}%)`
                              : `Cancel (${activeCloudJob?.stage ?? 'job'})`}
                          </span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={Boolean(validationError) || isLoadingCore || isLoadingSource}
                          onClick={() => void handleQuickCutExport()}
                          title={
                            isCloudModeSelected && !isCloudReady
                              ? isCloudUnreachable
                                ? 'Export server could not be reached — running privately in your browser'
                                : 'Export server not set up yet — running privately in your browser'
                              : undefined
                          }
                          className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg bg-blue-600 text-xs font-semibold text-white hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 whitespace-nowrap"
                        >
                          {isCloudReady ? (
                            <Cloud className="w-3.5 h-3.5" />
                          ) : isCloudModeSelected ? (
                            <ShieldCheck className="w-3.5 h-3.5" />
                          ) : (
                            <Scissors className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {isCloudReady
                              ? `Cloud Cut ${formatLabel}`
                              : isCloudModeSelected
                                ? `Quick Cut ${formatLabel} (Local)`
                                : `Quick Cut ${formatLabel}`}
                          </span>
                        </button>
                      )}

                      {clipResult && !isRendering && (
                        <a
                          href={clipResult.url}
                          download={clipResult.filename}
                          className="inline-flex items-center gap-1.5 px-3.5 h-9 rounded-lg bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Download ({formatBytes(clipResult.size)})</span>
                        </a>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`rounded-lg border-2 border-dashed transition-colors aspect-video max-h-[280px] w-full flex flex-col items-center justify-center gap-3 px-6 text-center ${
                isDragging ? 'border-blue-600 bg-blue-50/60' : 'border-slate-300 bg-slate-50'
              }`}
            >
              <Film className="w-10 h-10 text-slate-400" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-slate-800">
                  Drop your Main Video here, or paste a direct video link above
                </p>
                <p className="text-xs text-slate-500">
                  Generate clips first, then click any clip to edit framing, captions, emojis, and image/video insertions.
                </p>
              </div>
              <label
                htmlFor="video-file-input"
                className="mt-1 inline-flex items-center gap-2 px-4 py-2 min-h-[38px] rounded-lg bg-blue-600 text-sm font-medium text-white hover:bg-blue-700 cursor-pointer whitespace-nowrap"
              >
                <Upload className="w-4 h-4 shrink-0" />
                <span>Choose Video File</span>
              </label>
            </div>
          )}
        </section>

        <MomentsPanel
          hasVideo={Boolean(selectedFile)}
          duration={duration}
          isBusy={isLoadingSource}
          analyzingTask={analyzingTask}
          hasServerKey={hasServerGeminiKey}
          apiKey={geminiApiKey}
          focusPrompt={momentFocusPrompt}
          momentCount={momentCount}
          autoClipDuration={autoClipDuration}
          moments={moments}
          activeMomentIndex={activeMomentIndex}
          selectedMomentIndices={selectedMomentIndices}
          errorMessage={momentsError}
          retryStatusMessage={retryStatusMessage}
          skipLocalEdges={skipLocalEdges}
          onApiKeyChange={setGeminiApiKey}
          onFocusPromptChange={setMomentFocusPrompt}
          onMomentCountChange={setMomentCount}
          onAutoClipDurationChange={setAutoClipDuration}
          onToggleSkipLocalEdges={setSkipLocalEdges}
          onAnalyze={() => void runGeminiAnalysis('moments')}
          onAutoGenerateClips={() => void runGeminiAnalysis('auto-clips')}
          onGenerateLocalClips={handleGenerateLocalClips}
          onSelectMoment={handleSelectMoment}
          onToggleMomentCheck={handleToggleMomentCheck}
          onSelectAllMoments={handleSelectAllMoments}
          onClearMomentChecks={handleClearMomentChecks}
          onAddCheckedToQueue={handleAddCheckedToQueue}
          onQueueAllMoments={handleQueueAllMoments}
          isQueuingAll={isQueuingAll}
          unqueuedMomentsCount={unqueuedMomentsCount}
        />
        </div>

        {/* STEP 2: Review & Polish */}
        <div id="step-review" className="scroll-mt-20 space-y-6">
        <GeneratedClipsList
          clips={generatedClips}
          activeClipId={editingClipId}
          lastStyledClipId={lastStyledClipId}
          queuedClipIds={queuedClipIds}
          clipQueueStateById={
            new Map<string, ClipQueueState>(
              batchQueue
                .filter((q): q is BatchQueueItem & { clipId: string } => Boolean(q.clipId))
                .map((q) => [
                  q.clipId,
                  { status: q.status, progress: q.progress, error: q.error },
                ])
            )
          }
          styleApplyFeedback={styleApplyFeedback}
          onDismissStyleFeedback={() => setStyleApplyFeedback(null)}
          isBusy={isProcessingBatch || isRendering}
          isQueuingBatch={isQueuingAll}
          isBatchTranscribing={isBatchTranscribing}
          batchTranscribeProgress={batchTranscribeProgress}
          workerAvailable={isCloudReady}
          onEditClip={setEditingClipId}
          onOpenReelsFeed={() => setIsReelsFeedOpen(true)}
          onAddToQueue={handleAddClipToQueueById}
          onQueueUnrendered={handleQueueUnrenderedClips}
          onApplyStyleToAll={handleApplyStyleToAll}
          onApplyBrandKit={(kit: BrandKit, respectOverridesFlag: boolean) => {
            let applied = 0;
            let skipped = 0;
            const now = Date.now();
            setGeneratedClips((prev) =>
              prev.map((c) => {
                if (respectOverridesFlag && c.hasStyleOverride) {
                  skipped++;
                  return c;
                }
                applied++;
                const next = applyBrandKitToClip(c, kit, DEFAULT_CAPTION_STYLE);
                const changed = computeClipRenderSignature(c) !== computeClipRenderSignature(next);
                return {
                  ...next,
                  updatedAt: changed ? now : c.updatedAt,
                  renderRevision: changed ? (c.renderRevision ?? 1) + 1 : c.renderRevision,
                  renderedRevision: c.renderedRevision,
                  isDirty: changed ? true : c.isDirty,
                };
              })
            );
            setBatchQueue((prev) =>
              prev.map((q) => {
                if (!q.clipId || q.status !== 'done') return q;
                const matched = generatedClipsRef.current.find((c) => c.id === q.clipId);
                if (!matched || (respectOverridesFlag && matched.hasStyleOverride)) return q;
                const next = applyBrandKitToClip(matched, kit, DEFAULT_CAPTION_STYLE);
                const changed = computeClipRenderSignature(matched) !== computeClipRenderSignature(next);
                return changed ? { ...q, isOutdated: true } : q;
              })
            );
            const msg = `Applied Brand Kit "${kit.name}" to ${applied} clip(s)${skipped > 0 ? ` (${skipped} Keep override protected)` : ''}.`;
            setStyleApplyFeedback(msg);
            setStatusMessage(msg);
          }}
          onTranscribeUncaptioned={() => void handleTranscribeUncaptionedClips()}
          onCancelBatchTranscribe={handleCancelBatchTranscribe}
          onMergeTwo={handleMergeTwoGeneratedClips}
          onRemoveClip={handleRemoveGeneratedClip}
          onClearClips={handleClearGeneratedClips}
          onStatusMessage={setStatusMessage}
        />
        </div>

        {/* STEP 3: Export & Download */}
        <div id="step-export" className="scroll-mt-20 space-y-6">
        <BatchExportQueuePanel
          items={batchQueue}
          isProcessing={isProcessingBatch || isRendering}
          hasVideo={Boolean(selectedFile)}
          onStartBatch={() => void handleStartBatchExport()}
          onStopBatch={handleStopBatchExport}
          onEditItem={handleEditQueueItem}
          onMergeTwo={handleMergeTwoBatchItems}
          onRemoveItem={handleRemoveBatchItem}
          onClearQueue={handleClearBatchQueue}
        />

        <ExportSettingsPanel
          settings={defaultExportSettings}
          disabled={isLoadingSource}
          privacyMode={privacyMode}
          onChange={setDefaultExportSettings}
        />

        {/* Calm Export Status & Error Recovery Area (raw FFmpeg logs live inside Advanced / Logs drawer) */}
        {(isRendering || isLoadingCore || isUploadingCloud || activeCloudJob || errorMessage) && (
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            {(isRendering || isLoadingCore) && (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="inline-flex items-center gap-2 text-xs font-medium text-slate-900 min-w-0">
                    <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {isLoadingCore
                        ? 'Preparing video engine in your browser...'
                        : humanizeStatusMessage(statusMessage)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-xs font-mono text-slate-600 tabular-nums">
                      {isLoadingCore ? 'Loading' : `${progress}%`}
                    </span>
                    {isRendering && (
                      <button
                        type="button"
                        disabled={isCanceling}
                        onClick={cancelActiveExport}
                        className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-red-200 bg-white text-xs font-medium text-red-700 hover:bg-red-50"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>{isCanceling ? 'Canceling...' : 'Cancel'}</span>
                      </button>
                    )}
                  </div>
                </div>
                <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-600 transition-all duration-150"
                    style={{ width: `${isLoadingCore ? 20 : Math.max(4, progress)}%` }}
                  />
                </div>
                {effectiveLocalOnly && isRendering && (
                  <p className="text-xs text-slate-500 leading-relaxed">
                    {SLOW_BROWSER_RENDER_HINT}
                  </p>
                )}
              </div>
            )}

            {(isUploadingCloud || activeCloudJob) && (
              <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="font-semibold text-slate-900">
                      {isUploadingCloud
                        ? 'Uploading video...'
                        : activeCloudJob?.stage === 'completed'
                          ? 'Cloud export ready'
                          : activeCloudJob?.stage === 'failed'
                            ? 'Cloud export failed'
                            : 'Rendering in cloud...'}
                    </span>
                    <span className="text-slate-600 truncate">
                      {isUploadingCloud
                        ? cloudUploadDetail || 'Sending source video...'
                        : activeCloudJob?.message ||
                          (activeCloudJob?.artifactsPurged
                            ? 'Temporary cloud files removed.'
                            : '')}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isCloudJobActive && (
                      <button
                        type="button"
                        onClick={handleCancelCloudJob}
                        className="px-2.5 h-7 rounded-lg border border-red-200 bg-white text-xs font-medium text-red-700 hover:bg-red-50"
                      >
                        Cancel
                      </button>
                    )}
                    {activeCloudJob?.outputUrl && !activeCloudJob.artifactsPurged && (
                      <a
                        key={`${activeCloudJob.id}-rev-${activeCloudJob.renderRevision ?? 1}`}
                        href={
                          appendRevisionCacheBuster(
                            activeCloudJob.outputUrl,
                            activeCloudJob.renderRevision
                          ) ?? activeCloudJob.outputUrl
                        }
                        download={
                          activeCloudJob.outputFilename ||
                          `${activeCloudJob.clipId ?? 'clip'}-rev-${activeCloudJob.renderRevision ?? 1}.mp4`
                        }
                        className="inline-flex items-center gap-1.5 px-3 h-7 rounded-lg bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-700"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download MP4</span>
                      </a>
                    )}
                    {activeCloudJob &&
                      isTerminalJobStage(activeCloudJob.stage) &&
                      !activeCloudJob.artifactsPurged && (
                        <button
                          type="button"
                          disabled={isPurgingArtifacts}
                          onClick={() => void handlePurgeCloudArtifacts()}
                          className="inline-flex items-center gap-1 px-2.5 h-7 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:text-red-700 hover:border-red-200 disabled:opacity-50"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>{isPurgingArtifacts ? 'Removing...' : 'Delete Cloud Copy'}</span>
                        </button>
                      )}
                  </div>
                </div>
                {isCloudJobActive && (
                  <div className="h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-150"
                      style={{
                        width: `${Math.max(4, isUploadingCloud ? cloudUploadPct : activeCloudJob?.progress ?? 0)}%`,
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            {errorMessage && (
              <RecoveryErrorCard
                rawError={errorMessage}
                isLocalMode={effectiveLocalOnly}
                onRetry={() => void handleStartBatchExport()}
                onSwitchTo720p={() => {
                  setDefaultExportSettings((prev) => ({
                    ...prev,
                    resolution: '720p',
                    quality: 'low',
                  }));
                  setStatusMessage('Switched to 720p Draft preset for faster browser exports.');
                }}
                onTrimIntro={() => {
                  const nextStart = Math.min(Math.max(0, duration - 1), (Number.isNaN(startSeconds) ? 0 : startSeconds) + 2);
                  setStartInput(String(roundSeconds(nextStart)));
                  setStatusMessage('Trimmed the first 2 seconds — try exporting again.');
                }}
              />
            )}
          </section>
        )}

        <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
          <span>{humanizeStatusMessage(statusMessage)}</span>
          <button
            type="button"
            onClick={() => setIsAdvancedDrawerOpen(true)}
            className="text-slate-600 hover:text-slate-900 underline hover:no-underline whitespace-nowrap"
          >
            View Advanced / Logs
          </button>
        </div>
        </div>
      </main>

      <AdvancedLogsDrawer
        open={isAdvancedDrawerOpen}
        onClose={() => setIsAdvancedDrawerOpen(false)}
        logs={logs}
        onClearLogs={clearLogs}
        isCoreLoaded={isCoreLoaded}
        isCrossOriginIsolated={isCrossOriginIsolated}
        activeClip={activeEditingClip}
        clips={generatedClips}
        onOpenBackendSettings={() => setIsBackendSettingsOpen(true)}
      />

      {activeEditingClip && selectedFile && sourceUrl && (
        <ClipEditorModal
          key={activeEditingClip.id}
          clip={activeEditingClip}
          sourceFile={selectedFile}
          sourceUrl={sourceUrl}
          sourceDuration={duration}
          sourceWidth={resolution?.width ?? 1280}
          sourceHeight={resolution?.height ?? 720}
          geminiApiKey={geminiApiKey}
          recentCaptions={recentCaptions}
          isRendering={isRendering || isCloudJobActive}
          isCanceling={isCanceling}
          renderProgress={isUploadingCloud ? cloudUploadPct : isCloudJobActive ? activeCloudJob?.progress ?? 0 : progress}
          renderStatus={statusMessage}
          onClose={() => setEditingClipId(null)}
          onSave={handleSaveEditedClip}
          onQueueClip={(updated) => {
            const existing = generatedClipsRef.current.find((c) => c.id === updated.id);
            const changed =
              existing && computeClipRenderSignature(existing) !== computeClipRenderSignature(updated);
            const currentRev = existing?.renderRevision ?? updated.renderRevision ?? 1;
            const bumped: GeneratedClip = changed
              ? {
                  ...updated,
                  renderRevision: currentRev + 1,
                  renderedRevision: existing?.renderedRevision,
                  isDirty: true,
                }
              : updated;
            handleSaveEditedClip(bumped);
            enqueueClipObject(bumped);
          }}
          onExportClip={handleExportSingleEditedClip}
          onCancelExport={isCloudJobActive ? handleCancelCloudJob : cancelActiveExport}
          onExtractAudioWav={extractClipAudioWav}
          onExtractAudioChunks={extractClipAudioChunks}
          onCancelAudioExtraction={cancelAudioExtraction}
          onSaveRecentCaption={handleSaveRecentCaption}
          onRemoveRecentCaption={handleRemoveRecentCaption}
          onClearRecentCaptions={handleClearRecentCaptions}
          onApplyStyleToAll={handleApplyStyleToAll}
        />
      )}

      {isReelsFeedOpen && (
        <ReelsFeedModal
          clips={generatedClips}
          sourceUrl={sourceUrl}
          sourceWidth={resolution?.width ?? 1280}
          sourceHeight={resolution?.height ?? 720}
          onClose={() => setIsReelsFeedOpen(false)}
          onEditClip={setEditingClipId}
          onQueueClip={handleAddClipToQueueById}
        />
      )}

      {isBackendSettingsOpen && (
        <BackendSettingsModal
          settings={backendSettings}
          onSave={handleSaveBackendSettings}
          onClose={() => setIsBackendSettingsOpen(false)}
        />
      )}
    </div>
  );
}
