import crypto from 'node:crypto';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { z } from 'zod';
import {
  ClipManifestSchema,
  PrivacyModeSchema,
  ShotPlanEntrySchema,
  ShotPlanSchema,
  synthesizeShotPlanFromManifest,
  validateSafeObjectKey,
} from './manifest.js';
import {
  abortMultipartUpload,
  completeMultipartUpload,
  deleteObjectsByPrefix,
  deleteSingleObject,
  initMultipartUpload,
} from './s3.js';

export const RENDER_QUEUE_NAME = 'clipcut-renders';

const REDIS_URL = process.env.REDIS_URL?.trim() || 'redis://127.0.0.1:6379';
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST?.trim() || '0.0.0.0';
const JOB_TTL_SECONDS = Math.max(3600, (Number(process.env.ARTIFACT_TTL_HOURS) || 24) * 3600);

const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const renderQueue = new Queue(RENDER_QUEUE_NAME, { connection: redis });

export interface StoredJobRecord {
  id: string;
  clipId?: string;
  renderRevision?: number;
  keepOverride?: boolean;
  stage: 'queued' | 'downloading' | 'analyzing' | 'transcribing' | 'rendering' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  message?: string;
  error?: string;
  sourceKey: string;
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
  cancelRequested?: boolean;
  updatedAt: string;
}

const InitUploadBodySchema = z.object({
  filename: z.string().min(1).max(200),
  contentType: z.string().min(1).max(120).default('video/mp4'),
  sizeBytes: z.number().int().positive().max(10 * 1024 * 1024 * 1024),
  privacyMode: PrivacyModeSchema.optional(),
});

const CompleteUploadBodySchema = z.object({
  uploadId: z.string().min(1).max(512),
  sourceKey: z.string().min(1).max(512),
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().positive().max(10000),
        eTag: z.string().min(1).max(200),
      })
    )
    .min(1)
    .max(10000),
});

const AbortUploadBodySchema = z.object({
  uploadId: z.string().min(1).max(512),
  sourceKey: z.string().min(1).max(512),
});

const CreateJobBodySchema = z.object({
  idempotencyKey: z.string().min(4).max(200),
  privacyMode: PrivacyModeSchema.optional(),
  sourceKey: z.string().min(1).max(512),
  manifest: ClipManifestSchema,
  keepOverride: z.boolean().optional(),
  shotPlan: ShotPlanSchema.optional(),
  shots: z.array(ShotPlanEntrySchema).max(200).optional(),
});

function jobKey(jobId: string): string {
  return `clipcut:job:${jobId}`;
}

function idempKey(key: string): string {
  return `clipcut:idemp:${key}`;
}

async function getJob(jobId: string): Promise<StoredJobRecord | null> {
  const raw = await redis.get(jobKey(jobId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredJobRecord;
  } catch {
    return null;
  }
}

async function saveJob(record: StoredJobRecord): Promise<void> {
  record.updatedAt = new Date().toISOString();
  await redis.set(jobKey(record.id), JSON.stringify(record), 'EX', JOB_TTL_SECONDS);
}

const app = Fastify({ logger: true, bodyLimit: 2 * 1024 * 1024 });

const allowedOrigins = (process.env.CORS_ORIGIN ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

await app.register(cors, {
  origin: allowedOrigins.length > 0 ? allowedOrigins : true,
  methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
});

app.get('/v1/health', async () => {
  return {
    ok: true,
    service: 'clipcut-render-server',
    capabilities: {
      shotIntelSidecar: Boolean(process.env.SHOT_INTEL_SIDECAR_URL?.trim()),
      hwAccelPreference: process.env.FFMPEG_ENCODER?.trim() || 'auto',
      loudnessNormalization: true,
      revisionCleanup: true,
      transcriptCache: true,
    },
    timestamp: new Date().toISOString(),
  };
});

app.post('/v1/uploads/init', async (req, reply) => {
  const parsed = InitUploadBodySchema.safeParse(req.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: 'Invalid upload init payload' });
  }
  const safeName = parsed.data.filename.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-80);
  const sourceKey = `uploads/${crypto.randomUUID()}-${safeName}`;
  const plan = await initMultipartUpload({
    sourceKey,
    contentType: parsed.data.contentType,
    sizeBytes: parsed.data.sizeBytes,
  });
  return reply.send(plan);
});

app.post('/v1/uploads/complete', async (req, reply) => {
  const parsed = CompleteUploadBodySchema.safeParse(req.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: 'Invalid upload complete payload' });
  }
  let sourceKey: string;
  try {
    sourceKey = validateSafeObjectKey(parsed.data.sourceKey, 'uploads/');
  } catch {
    return reply.code(400).send({ error: 'Invalid sourceKey' });
  }
  await completeMultipartUpload({
    sourceKey,
    uploadId: parsed.data.uploadId,
    parts: parsed.data.parts,
  });
  return reply.send({ ok: true, sourceKey });
});

app.post('/v1/uploads/abort', async (req, reply) => {
  const parsed = AbortUploadBodySchema.safeParse(req.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: 'Invalid upload abort payload' });
  }
  let sourceKey: string;
  try {
    sourceKey = validateSafeObjectKey(parsed.data.sourceKey, 'uploads/');
  } catch {
    return reply.code(400).send({ error: 'Invalid sourceKey' });
  }
  await abortMultipartUpload({ sourceKey, uploadId: parsed.data.uploadId });
  return reply.send({ ok: true });
});

app.post('/v1/jobs', async (req, reply) => {
  const parsed = CreateJobBodySchema.safeParse(req.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: 'Invalid job payload' });
  }

  let sourceKey: string;
  try {
    sourceKey = validateSafeObjectKey(parsed.data.sourceKey, 'uploads/');
  } catch {
    return reply.code(400).send({ error: 'Invalid sourceKey' });
  }
  const existingId = await redis.get(idempKey(parsed.data.idempotencyKey));
  if (existingId) {
    const existing = await getJob(existingId);
    if (existing) {
      return reply.send(existing);
    }
  }

  const resolvedShotPlan = parsed.data.shotPlan
    ? {
        ...parsed.data.shotPlan,
        clipId: parsed.data.manifest.clipId,
        keepOverride: parsed.data.keepOverride ?? parsed.data.shotPlan.keepOverride,
        shots:
          parsed.data.shots && parsed.data.shots.length > 0
            ? parsed.data.shots
            : parsed.data.shotPlan.shots,
      }
    : synthesizeShotPlanFromManifest(parsed.data.manifest, {
        keepOverride: parsed.data.keepOverride,
        shots: parsed.data.shots,
      });

  const jobId = `job_${crypto.randomBytes(8).toString('hex')}`;
  const record: StoredJobRecord = {
    id: jobId,
    clipId: parsed.data.manifest.clipId,
    renderRevision: resolvedShotPlan.renderRevision,
    keepOverride: resolvedShotPlan.keepOverride,
    stage: 'queued',
    progress: 0,
    message: `Queued for worker rendering (rev-${resolvedShotPlan.renderRevision})`,
    sourceKey,
    updatedAt: new Date().toISOString(),
  };

  await saveJob(record);
  await redis.set(idempKey(parsed.data.idempotencyKey), jobId, 'EX', JOB_TTL_SECONDS);
  await redis.set(`clipcut:clip-latest-job:${parsed.data.manifest.clipId}`, jobId, 'EX', JOB_TTL_SECONDS);

  await renderQueue.add(
    'render-clip',
    {
      jobId,
      sourceKey,
      manifest: {
        ...parsed.data.manifest,
        shotPlan: resolvedShotPlan,
      },
      shotPlan: resolvedShotPlan,
      keepOverride: resolvedShotPlan.keepOverride,
    },
    {
      jobId,
      removeOnComplete: { age: JOB_TTL_SECONDS },
      removeOnFail: { age: JOB_TTL_SECONDS },
    }
  );

  return reply.code(202).send(record);
});

app.get<{ Querystring: { clipId?: string } }>('/v1/jobs', async (req, reply) => {
  const clipId = req.query.clipId?.replace(/[^a-zA-Z0-9._-]/g, '');
  if (clipId) {
    const latestId = await redis.get(`clipcut:clip-latest-job:${clipId}`);
    if (!latestId) return reply.send({ jobs: [] });
    const rec = await getJob(latestId);
    return reply.send({ jobs: rec ? [rec] : [] });
  }
  const active = await renderQueue.getJobs(['active', 'waiting', 'delayed', 'completed'], 0, 25);
  const records = (
    await Promise.all(active.map((j) => (j.id ? getJob(String(j.id)) : Promise.resolve(null))))
  ).filter((r): r is StoredJobRecord => Boolean(r));
  return reply.send({ jobs: records });
});

app.get<{ Params: { key: string } }>('/v1/cache/transcript/:key', async (req, reply) => {
  const safeKey = req.params.key.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 160);
  if (!safeKey) return reply.code(400).send({ error: 'Invalid cache key' });
  const raw = await redis.get(`clipcut:txcache:${safeKey}`);
  if (!raw) return reply.code(404).send({ error: 'Cache miss' });
  try {
    return reply.send({ ok: true, cacheKey: safeKey, data: JSON.parse(raw) });
  } catch {
    return reply.code(404).send({ error: 'Corrupt cache entry' });
  }
});

app.post<{ Params: { key: string } }>('/v1/cache/transcript/:key', async (req, reply) => {
  const safeKey = req.params.key.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 160);
  if (!safeKey) return reply.code(400).send({ error: 'Invalid cache key' });
  const raw = JSON.stringify(req.body ?? {});
  if (raw.length > 512 * 1024) {
    return reply.code(413).send({ error: 'Transcript cache entry too large' });
  }
  await redis.set(`clipcut:txcache:${safeKey}`, raw, 'EX', JOB_TTL_SECONDS);
  return reply.send({ ok: true, cacheKey: safeKey });
});

app.get<{ Params: { id: string } }>('/v1/jobs/:id', async (req, reply) => {
  const jobId = req.params.id.replace(/[^a-zA-Z0-9._-]/g, '');
  const record = await getJob(jobId);
  if (!record) {
    return reply.code(404).send({ error: 'Job not found' });
  }
  return reply.send(record);
});

app.post<{ Params: { id: string } }>('/v1/jobs/:id/cancel', async (req, reply) => {
  const jobId = req.params.id.replace(/[^a-zA-Z0-9._-]/g, '');
  const record = await getJob(jobId);
  if (!record) {
    return reply.code(404).send({ error: 'Job not found' });
  }
  if (record.stage !== 'completed' && record.stage !== 'failed') {
    record.cancelRequested = true;
    record.stage = 'cancelled';
    record.message = 'Cancellation requested';
    await saveJob(record);
    await redis.set(`clipcut:cancel:${jobId}`, '1', 'EX', 3600);
  }
  return reply.send(record);
});

app.delete<{ Params: { id: string } }>('/v1/jobs/:id/artifacts', async (req, reply) => {
  const jobId = req.params.id.replace(/[^a-zA-Z0-9._-]/g, '');
  const record = await getJob(jobId);
  if (!record) {
    return reply.code(404).send({ error: 'Job not found' });
  }

  let deletedCount = 0;
  deletedCount += await deleteObjectsByPrefix(`jobs/${jobId}/`);
  if (record.outputKey && !record.outputKey.startsWith(`jobs/${jobId}/`)) {
    await deleteSingleObject(record.outputKey).catch(() => undefined);
    deletedCount += 1;
  }
  if (record.sourceKey.startsWith('uploads/')) {
    await deleteSingleObject(record.sourceKey).catch(() => undefined);
    deletedCount += 1;
  }

  record.artifactsPurged = true;
  record.outputUrl = undefined;
  record.message = `Purged ${deletedCount} stored object(s).`;
  await saveJob(record);

  return reply.send({ ok: true, message: record.message });
});

app.listen({ port: PORT, host: HOST }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
