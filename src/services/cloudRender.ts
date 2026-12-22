import type { ClipManifest, PrivacyMode, ShotPlan, ShotPlanEntry } from '../types/manifest';

export type CloudJobStage =
  | 'queued'
  | 'downloading'
  | 'analyzing'
  | 'transcribing'
  | 'rendering'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface BackendSettings {
  cloudApiBaseUrl: string;
  localHelperBaseUrl: string;
}

export interface UploadPartPlan {
  partNumber: number;
  url: string;
}

export interface InitMultipartUploadResponse {
  uploadId: string;
  sourceKey: string;
  partSizeBytes: number;
  parts: UploadPartPlan[];
}

export interface CompletedUploadPart {
  partNumber: number;
  eTag: string;
}

export interface CloudJobRecord {
  id: string;
  clipId?: string;
  renderRevision?: number;
  keepOverride?: boolean;
  stage: CloudJobStage;
  progress: number; // 0..100
  message?: string;
  error?: string;
  outputKey?: string;
  outputUrl?: string;
  outputFilename?: string;
  outputSizeBytes?: number;
  outputDurationSec?: number;
  encoderUsed?: string;
  analyzerBackend?: 'sidecar' | 'heuristic';
  loudnessNormalized?: boolean;
  purgedRevisionsCount?: number;
  introFlagged?: boolean;
  recommendedIntroTrimSec?: number;
  artifactsPurged?: boolean;
  updatedAt?: string;
}

export interface EndpointResolution {
  baseUrl: string | null;
  source: 'env' | 'settings' | 'none';
  configured: boolean;
  hint: string;
}

const BACKEND_SETTINGS_KEY = 'clipcut_backend_settings_v1';
export const DEFAULT_LOCAL_HELPER_URL = 'http://127.0.0.1:4789';
export const LOCAL_ONLY_SIZE_WARN_BYTES = 150 * 1024 * 1024; // 150 MB
export const LOCAL_ONLY_DURATION_WARN_SEC = 10 * 60; // 10 min
export const WORKER_PREFERRED_DURATION_SEC = 60;

export function shouldPreferWorkerForClip(durationSec: number, isBatch = false): boolean {
  return isBatch || durationSec >= WORKER_PREFERRED_DURATION_SEC;
}

function normalizeHttpBaseUrl(raw: string | undefined | null): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function loadBackendSettings(): BackendSettings {
  try {
    const raw = localStorage.getItem(BACKEND_SETTINGS_KEY);
    if (!raw) {
      return {
        cloudApiBaseUrl: '',
        localHelperBaseUrl: DEFAULT_LOCAL_HELPER_URL,
      };
    }
    const parsed = JSON.parse(raw) as Partial<BackendSettings>;
    return {
      cloudApiBaseUrl: typeof parsed.cloudApiBaseUrl === 'string' ? parsed.cloudApiBaseUrl : '',
      localHelperBaseUrl:
        typeof parsed.localHelperBaseUrl === 'string' && parsed.localHelperBaseUrl.trim()
          ? parsed.localHelperBaseUrl
          : DEFAULT_LOCAL_HELPER_URL,
    };
  } catch {
    return {
      cloudApiBaseUrl: '',
      localHelperBaseUrl: DEFAULT_LOCAL_HELPER_URL,
    };
  }
}

export function saveBackendSettings(next: BackendSettings): void {
  try {
    localStorage.setItem(BACKEND_SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / privacy mode failures
  }
}

export function getEnvCloudApiBaseUrl(): string | null {
  const envVal = (import.meta.env?.VITE_API_BASE_URL as string | undefined) ?? '';
  return normalizeHttpBaseUrl(envVal);
}

export function resolveBackendEndpoint(
  mode: PrivacyMode,
  settings: BackendSettings
): EndpointResolution {
  if (mode === 'local-only') {
    return {
      baseUrl: null,
      source: 'none',
      configured: true,
      hint: 'Private — exports directly in your browser with no upload',
    };
  }

  if (mode === 'local-helper') {
    const configuredUrl = normalizeHttpBaseUrl(settings.localHelperBaseUrl);
    if (!configuredUrl) {
      return {
        baseUrl: null,
        source: 'none',
        configured: false,
        hint: 'Local Helper not set up yet — running privately in your browser',
      };
    }
    return {
      baseUrl: configuredUrl,
      source: 'settings',
      configured: true,
      hint: `Native helper target: ${configuredUrl}`,
    };
  }

  // ephemeral-cloud: prefer explicit settings override, then VITE_API_BASE_URL
  const settingsUrl = normalizeHttpBaseUrl(settings.cloudApiBaseUrl);
  if (settingsUrl) {
    return {
      baseUrl: settingsUrl,
      source: 'settings',
      configured: true,
      hint: `Ephemeral cloud endpoint: ${settingsUrl}`,
    };
  }

  const envUrl = getEnvCloudApiBaseUrl();
  if (envUrl) {
    return {
      baseUrl: envUrl,
      source: 'env',
      configured: true,
      hint: `Ephemeral cloud endpoint: ${envUrl}`,
    };
  }

  return {
    baseUrl: null,
    source: 'none',
    configured: false,
    hint: 'Backend not configured — running Local Only',
  };
}

async function readJsonOrError<T>(res: Response, label: string): Promise<T> {
  const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const serverMsg =
      typeof payload.error === 'string'
        ? payload.error
        : typeof payload.message === 'string'
          ? payload.message
          : null;
    throw new Error(serverMsg || `${label} failed (HTTP ${res.status})`);
  }
  return payload as T;
}

export async function abortMultipartUpload(params: {
  baseUrl: string;
  uploadId: string;
  sourceKey: string;
}): Promise<void> {
  const { baseUrl, uploadId, sourceKey } = params;
  try {
    await fetch(`${baseUrl}/v1/uploads/abort`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId, sourceKey }),
    });
  } catch {
    // Best-effort abort cleanup
  }
}

export async function uploadSourceMultipart(params: {
  baseUrl: string;
  file: File;
  privacyMode: PrivacyMode;
  signal?: AbortSignal;
  onProgress?: (pct: number, detail: string) => void;
}): Promise<{ sourceKey: string; uploadId: string }> {
  const { baseUrl, file, privacyMode, signal, onProgress } = params;
  if (signal?.aborted) {
    throw new DOMException('Upload canceled', 'AbortError');
  }

  onProgress?.(2, 'Initializing multipart presigned upload...');
  const initRes = await fetch(`${baseUrl}/v1/uploads/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      filename: file.name,
      contentType: file.type || 'video/mp4',
      sizeBytes: file.size,
      privacyMode,
    }),
  });
  const plan = await readJsonOrError<InitMultipartUploadResponse>(initRes, 'Upload init');

  if (!plan.uploadId || !plan.sourceKey || !Array.isArray(plan.parts) || plan.parts.length === 0) {
    throw new Error('Upload init returned an invalid presigned part list.');
  }

  const partSize = Math.max(1024 * 1024, plan.partSizeBytes || 8 * 1024 * 1024);
  const completedParts: CompletedUploadPart[] = [];

  try {
    for (let i = 0; i < plan.parts.length; i++) {
      if (signal?.aborted) {
        throw new DOMException('Upload canceled', 'AbortError');
      }
      const part = plan.parts[i];
      const startByte = (part.partNumber - 1) * partSize;
      const endByte = Math.min(file.size, startByte + partSize);
      const chunk = file.slice(startByte, endByte);

      const pct = Math.min(95, Math.round(5 + ((i + 0.5) / plan.parts.length) * 85));
      onProgress?.(pct, `Uploading part ${i + 1}/${plan.parts.length}...`);

      const putRes = await fetch(part.url, {
        method: 'PUT',
        signal,
        body: chunk,
      });
      if (!putRes.ok) {
        throw new Error(`Part ${part.partNumber} PUT failed (HTTP ${putRes.status})`);
      }

      const rawEtag = putRes.headers.get('ETag') || putRes.headers.get('etag') || '';
      const eTag = rawEtag.replace(/^"|"$/g, '') || `part-${part.partNumber}`;
      completedParts.push({ partNumber: part.partNumber, eTag });
    }

    if (signal?.aborted) {
      throw new DOMException('Upload canceled', 'AbortError');
    }

    onProgress?.(96, 'Finalizing multipart upload...');
    const completeRes = await fetch(`${baseUrl}/v1/uploads/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        uploadId: plan.uploadId,
        sourceKey: plan.sourceKey,
        parts: completedParts,
      }),
    });
    await readJsonOrError<{ ok?: boolean }>(completeRes, 'Upload complete');
    onProgress?.(100, 'Upload complete');
    return { sourceKey: plan.sourceKey, uploadId: plan.uploadId };
  } catch (err) {
    // Always abort incomplete multipart upload on failure or cancellation.
    await abortMultipartUpload({
      baseUrl,
      uploadId: plan.uploadId,
      sourceKey: plan.sourceKey,
    });
    throw err;
  }
}

export async function createJob(params: {
  baseUrl: string;
  idempotencyKey: string;
  privacyMode: PrivacyMode;
  sourceKey: string;
  manifest: ClipManifest;
  keepOverride?: boolean;
  shotPlan?: ShotPlan;
  shots?: ShotPlanEntry[];
  signal?: AbortSignal;
}): Promise<CloudJobRecord> {
  const {
    baseUrl,
    idempotencyKey,
    privacyMode,
    sourceKey,
    manifest,
    keepOverride,
    shotPlan,
    shots,
    signal,
  } = params;
  const res = await fetch(`${baseUrl}/v1/jobs`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    signal,
    body: JSON.stringify({
      idempotencyKey,
      privacyMode,
      sourceKey,
      manifest,
      ...(keepOverride !== undefined ? { keepOverride } : {}),
      ...(shotPlan ? { shotPlan } : {}),
      ...(shots && shots.length > 0 ? { shots } : {}),
    }),
  });
  return readJsonOrError<CloudJobRecord>(res, 'Create job');
}

export async function getJobStatus(params: {
  baseUrl: string;
  jobId: string;
  signal?: AbortSignal;
}): Promise<CloudJobRecord> {
  const { baseUrl, jobId, signal } = params;
  const res = await fetch(`${baseUrl}/v1/jobs/${encodeURIComponent(jobId)}`, {
    method: 'GET',
    signal,
  });
  return readJsonOrError<CloudJobRecord>(res, 'Get job status');
}

export async function cancelJob(params: {
  baseUrl: string;
  jobId: string;
}): Promise<CloudJobRecord | null> {
  const { baseUrl, jobId } = params;
  try {
    const res = await fetch(`${baseUrl}/v1/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
    });
    if (!res.ok) return null;
    return (await res.json().catch(() => null)) as CloudJobRecord | null;
  } catch {
    return null;
  }
}

export async function purgeJobArtifacts(params: {
  baseUrl: string;
  jobId: string;
}): Promise<{ ok: boolean; message: string }> {
  const { baseUrl, jobId } = params;
  const res = await fetch(`${baseUrl}/v1/jobs/${encodeURIComponent(jobId)}/artifacts`, {
    method: 'DELETE',
  });
  const payload = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
  if (!res.ok) {
    throw new Error(payload.error || `Strict Purge failed (HTTP ${res.status})`);
  }
  return {
    ok: true,
    message: payload.message || `All artifacts purged for job ${jobId}.`,
  };
}

export function isTerminalJobStage(stage: CloudJobStage): boolean {
  return stage === 'completed' || stage === 'failed' || stage === 'cancelled';
}

export async function checkBackendReachable(
  baseUrl: string,
  timeoutMs = 3000
): Promise<{ reachable: boolean; reason?: string }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/v1/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (res.ok) return { reachable: true };
    // Treat 404 on /v1/health as server responding (just missing optional health route)
    if (res.status === 404 || res.status === 405) {
      return { reachable: true };
    }
    return { reachable: false, reason: `HTTP ${res.status}` };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { reachable: false, reason: 'Timed out' };
    }
    return {
      reachable: false,
      reason: err instanceof Error ? err.message : 'Unreachable',
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function pollJobUntilComplete(params: {
  baseUrl: string;
  jobId: string;
  signal?: AbortSignal;
  pollIntervalMs?: number;
  onUpdate: (job: CloudJobRecord) => void;
}): Promise<CloudJobRecord> {
  const { baseUrl, jobId, signal, pollIntervalMs = 1500, onUpdate } = params;

  while (!signal?.aborted) {
    const job = await getJobStatus({ baseUrl, jobId, signal });
    onUpdate(job);
    if (isTerminalJobStage(job.stage)) {
      return job;
    }
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, pollIntervalMs);
      if (signal) {
        signal.addEventListener(
          'abort',
          () => {
            window.clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      }
    });
  }

  await cancelJob({ baseUrl, jobId });
  const cancelled: CloudJobRecord = {
    id: jobId,
    stage: 'cancelled',
    progress: 0,
    message: 'Cancelled by user.',
  };
  onUpdate(cancelled);
  return cancelled;
}
