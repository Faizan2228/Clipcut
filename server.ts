import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI } from '@google/genai';

interface FrameSampleInput {
  timestampSec: number;
  mimeType: string;
  dataBase64: string;
}

interface AnalyzeMomentsRequestBody {
  mode?: 'video' | 'frames';
  task?: 'moments' | 'auto-clips';
  durationSec?: number;
  targetClipDurationSec?: number;
  desiredCount?: 'auto' | number;
  focusPrompt?: string;
  videoMimeType?: string;
  videoBase64?: string;
  frames?: FrameSampleInput[];
  streamProgress?: boolean;
}

interface TranscribeRequestBody {
  audioBase64?: string;
  audioMimeType?: string;
  durationSec?: number;
}

type FramingMode = 'crop' | 'blur-fit' | 'letterbox' | 'split';

interface VideoMoment {
  title: string;
  startSec: number;
  endSec: number;
  reason: string;
  framingMode: FramingMode;
  focusX: number;
}

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

function resolveRequestedMomentCap(
  desiredCount: AnalyzeMomentsRequestBody['desiredCount'],
  durationSec: number
): number {
  if (typeof desiredCount === 'number' && Number.isFinite(desiredCount)) {
    return Math.min(20, Math.max(1, Math.round(desiredCount)));
  }
  if (typeof desiredCount === 'string' && desiredCount !== 'auto') {
    const parsed = Number(desiredCount);
    if (Number.isFinite(parsed)) {
      return Math.min(20, Math.max(1, Math.round(parsed)));
    }
  }
  if (durationSec < 45) return 5;
  if (durationSec < 180) return 8;
  if (durationSec < 600) return 12;
  return 15;
}

function sanitizeMoments(
  rawMoments: unknown,
  durationSec: number,
  maxMoments: number
): VideoMoment[] {
  if (!Array.isArray(rawMoments)) return [];
  const maxDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 3600;

  const normalized: VideoMoment[] = [];
  for (const item of rawMoments) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const title = typeof record.title === 'string' ? record.title.trim() : '';
    const reason = typeof record.reason === 'string' ? record.reason.trim() : '';
    const rawStart = Number(record.startSec);
    const rawEnd = Number(record.endSec);

    if (!title || !Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;

    const startSec = roundTwo(Math.min(Math.max(rawStart, 0), Math.max(0, maxDuration - 0.5)));
    let endSec = roundTwo(Math.min(Math.max(rawEnd, startSec + 0.5), maxDuration));

    if (endSec <= startSec) {
      endSec = roundTwo(Math.min(maxDuration, startSec + 1));
    }
    if (endSec <= startSec) continue;

    const rawMode = typeof record.framingMode === 'string' ? record.framingMode.trim() : '';
    const framingMode: FramingMode =
      rawMode === 'blur-fit' ||
      rawMode === 'letterbox' ||
      rawMode === 'split' ||
      rawMode === 'crop'
        ? rawMode
        : 'crop';
    const rawFocusX = Number(record.focusX);
    const focusX = Number.isFinite(rawFocusX)
      ? Math.round(Math.min(100, Math.max(0, rawFocusX)))
      : 50;

    normalized.push({
      title: title.slice(0, 90),
      startSec,
      endSec,
      reason: (reason || 'Highlighted video segment.').slice(0, 220),
      framingMode,
      focusX,
    });
  }

  // Sort chronologically and enforce non-overlapping boundaries
  normalized.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

  const nonOverlapping: VideoMoment[] = [];
  for (const candidate of normalized) {
    if (nonOverlapping.length >= maxMoments) break;

    const prev = nonOverlapping[nonOverlapping.length - 1];
    if (!prev) {
      nonOverlapping.push(candidate);
      continue;
    }

    if (candidate.startSec >= prev.endSec) {
      nonOverlapping.push(candidate);
      continue;
    }

    // Trim overlapping start if meaningful duration remains after the previous clip
    const adjustedStart = roundTwo(prev.endSec);
    if (candidate.endSec - adjustedStart >= 0.5) {
      nonOverlapping.push({
        ...candidate,
        startSec: adjustedStart,
      });
    }
  }

  return nonOverlapping;
}

const PRIMARY_GEMINI_MODEL = 'gemini-4-hydrogen';
const BACKUP_GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-2.5-flash'] as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function classifyGeminiError(err: unknown): {
  status: number;
  message: string;
  isTransientBusy: boolean;
  isModelUnavailable: boolean;
} {
  const errObj = err as { status?: number; code?: number; message?: string } | undefined;
  const rawMessage = err instanceof Error ? err.message : String(err ?? 'Gemini moment analysis failed.');
  const upper = rawMessage.toUpperCase();

  let status = Number(errObj?.status ?? errObj?.code ?? 0);
  if (!Number.isFinite(status) || status < 400) {
    if (upper.includes('API_KEY_INVALID') || upper.includes('400')) {
      status = 400;
    } else if (upper.includes('PERMISSION_DENIED') || upper.includes('403')) {
      status = 403;
    } else if (upper.includes('NOT_FOUND') || upper.includes('404')) {
      status = 404;
    } else if (upper.includes('RESOURCE_EXHAUSTED') || upper.includes('429')) {
      status = 429;
    } else if (
      upper.includes('503') ||
      upper.includes('UNAVAILABLE') ||
      upper.includes('HIGH DEMAND') ||
      upper.includes('OVERLOADED')
    ) {
      status = 503;
    } else {
      status = 500;
    }
  }

  return {
    status,
    message: rawMessage,
    isTransientBusy: status === 503 || status === 429,
    isModelUnavailable: status === 404,
  };
}

const ALLOWED_AUTO_CLIP_DURATIONS = new Set([10, 20, 30, 45, 60, 90]);

function resolveTargetClipDurationSec(raw: unknown): number {
  const n = Number(raw);
  if (ALLOWED_AUTO_CLIP_DURATIONS.has(n)) return n;
  return 30;
}

function buildCaptionLinesFromTranscript(
  transcript: string,
  durationSec: number
): Array<{ id: string; startSec: number; endSec: number; text: string; position: 'bottom' }> {
  const cleaned = transcript.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];

  // Prefer natural sentence/line breaks into concise caption chunks (~5-10 words)
  const rawChunks = cleaned
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  for (const raw of rawChunks) {
    const words = raw.split(/\s+/).filter(Boolean);
    if (words.length <= 9) {
      chunks.push(raw);
    } else {
      for (let i = 0; i < words.length; i += 7) {
        chunks.push(words.slice(i, i + 7).join(' '));
      }
    }
  }

  const safeChunks = chunks.slice(0, 60);
  if (safeChunks.length === 0) return [];

  const totalDur = Math.max(1, Number.isFinite(durationSec) && durationSec > 0 ? durationSec : safeChunks.length * 2.5);
  const totalWords = safeChunks.reduce((sum, c) => sum + Math.max(1, c.split(/\s+/).length), 0);

  let cursor = 0;
  return safeChunks.map((text, idx) => {
    const words = Math.max(1, text.split(/\s+/).length);
    const sliceDur = Math.max(0.8, (words / totalWords) * totalDur);
    const startSec = roundTwo(cursor);
    const endSec =
      idx === safeChunks.length - 1
        ? roundTwo(Math.max(startSec + 0.5, totalDur))
        : roundTwo(Math.min(totalDur, Math.max(startSec + 0.5, cursor + sliceDur)));
    cursor = endSec;
    return {
      id: `cap-${Date.now()}-${idx}`,
      startSec,
      endSec,
      text: text.slice(0, 120),
      position: 'bottom' as const,
    };
  });
}

function buildFriendlyBusyMessage(status: number, rawMessage: string): string {
  if (status === 503) {
    return 'Gemini is temporarily overloaded (503 high demand), even after retrying with backup models. You can generate clips locally below.';
  }
  if (status === 429) {
    return 'Gemini rate limit reached (429), even after retrying with backup models. Wait a moment or generate clips locally below.';
  }
  return rawMessage;
}

const TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';
const SERVER_GEMINI_KEY = process.env.GEMINI_API_KEY?.trim() || '';
const sharedAudioAi = SERVER_GEMINI_KEY
  ? new GoogleGenAI({
      apiKey: SERVER_GEMINI_KEY,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

async function startServer() {
  const app = express();

  app.use((req, res, next) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
    if (req.path.startsWith('/ffmpeg/')) {
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    }
    next();
  });

  app.use(express.json({ limit: '32mb' }));

  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    const maybeErr = err as { status?: number; statusCode?: number; type?: string } | null;
    if (
      maybeErr &&
      (maybeErr.status === 413 ||
        maybeErr.statusCode === 413 ||
        maybeErr.type === 'entity.too.large')
    ) {
      res.status(413).json({
        error: 'Audio chunk exceeded the server payload limit (HTTP 413). Splitting into smaller chunks...',
        isPayloadTooLarge: true,
      });
      return;
    }
    next(err);
  });

  app.get('/api/gemini-status', (_req, res) => {
    res.json({
      hasServerKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
  });

  app.post('/api/analyze-moments', async (req, res) => {
    const body = (req.body || {}) as AnalyzeMomentsRequestBody;
    const useStream = Boolean(body.streamProgress);
    let streamStarted = false;

    const sendEvent = (payload: Record<string, unknown>) => {
      if (!useStream) return;
      if (!streamStarted) {
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.flushHeaders?.();
        streamStarted = true;
      }
      res.write(`${JSON.stringify(payload)}\n`);
    };

    try {
      const headerKey = req.header('x-gemini-api-key')?.trim();
      const apiKey = headerKey || process.env.GEMINI_API_KEY?.trim();

      if (!apiKey) {
        res.status(400).json({
          error:
            'No Gemini API key is configured. Enter a Gemini API key in the AI Moments panel or set GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }

      const durationSec = Number(body.durationSec);
      if (!Number.isFinite(durationSec) || durationSec <= 0) {
        res.status(400).json({ error: 'A valid positive video duration is required.' });
        return;
      }

      const task = body.task === 'auto-clips' ? 'auto-clips' : 'moments';
      const targetClipDurationSec = resolveTargetClipDurationSec(body.targetClipDurationSec);
      const minClipSec = Math.max(5, Math.round(targetClipDurationSec * 0.8));
      const maxClipSec = Math.round(targetClipDurationSec * 1.18);
      const targetMaxMoments =
        task === 'auto-clips'
          ? Math.min(20, Math.max(1, Math.floor(durationSec / targetClipDurationSec)))
          : resolveRequestedMomentCap(body.desiredCount, durationSec);
      const minSuggested =
        task === 'auto-clips'
          ? Math.max(1, Math.min(targetMaxMoments, Math.floor(targetMaxMoments * 0.7)))
          : Math.min(targetMaxMoments, Math.max(2, Math.floor(targetMaxMoments * 0.6)));
      const focusPrompt = typeof body.focusPrompt === 'string' ? body.focusPrompt.trim() : '';
      const mode = body.mode === 'frames' ? 'frames' : 'video';

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const framingHintPrompt =
        'For each clip, include a framingMode hint and horizontal focusX (0-100): choose "crop" with focusX aimed at the primary speaker/subject when a single portrait crop fits cleanly, "split" when two separated subjects/speakers can stack top-and-bottom in 9:16, "blur-fit" for wide shots over a blurred backdrop, or "letterbox" for wide cinematic/trailer shots or multi-subject edits where preserving the full frame with solid black bars looks cleanest.';

      const instructionLines =
        task === 'auto-clips'
          ? [
              `Auto-generate up to ${targetMaxMoments} (at least ${minSuggested}) self-contained vertical-ready highlight clips from this ${durationSec.toFixed(
                2
              )}-second video.`,
              'Inspect the video visuals and spoken dialogue/audio (or sampled chronological frames) to explicitly DETECT and EXCLUDE intros/title sequences, opening slates, sponsor/ad reads, mid-roll promotions, end-cards/subscribe screens, and closing credits.',
              durationSec >= targetClipDurationSec + 5
                ? `Target approximately ${minClipSec} to ${maxClipSec} seconds (ideally ~${targetClipDurationSec}s) per clip across the usable content range, strictly non-overlapping in chronological order (next startSec >= previous endSec) and strictly inside [0, total duration].`
                : 'Keep each clip inside [0, total duration], strictly non-overlapping in chronological order.',
              focusPrompt ? `Prioritize segments matching this user focus: "${focusPrompt}".` : '',
              framingHintPrompt,
              'Return JSON matching the schema with title, startSec, endSec, reason, framingMode, and focusX.',
            ]
              .filter(Boolean)
              .join(' ')
          : [
              `Analyze this video (total duration: ${durationSec.toFixed(
                2
              )} seconds) and return between ${minSuggested} and ${targetMaxMoments} distinct, non-overlapping clip moments.`,
              `Spread moments across the full timeline where notable content appears so there are no large missed sections, and ensure every moment is strictly non-overlapping in chronological order (next startSec >= previous endSec).`,
              'Each moment must have realistic boundaries inside [0, total duration] with startSec < endSec.',
              'Keep each clip concise and focused (typically 4 to 30 seconds depending on pacing and total duration).',
              focusPrompt ? `Prioritize moments matching this user focus: "${focusPrompt}".` : '',
              framingHintPrompt,
              'Return JSON matching the schema with title, startSec, endSec, reason, framingMode, and focusX.',
            ]
              .filter(Boolean)
              .join(' ');

      const inputParts: Array<
        | { type: 'text'; text: string }
        | { type: 'video'; mime_type: string; data: string }
        | { type: 'image'; mime_type: string; data: string }
      > = [];

      if (mode === 'video') {
        if (!body.videoBase64 || !body.videoMimeType) {
          res.status(400).json({ error: 'Missing video data for analysis.' });
          return;
        }
        inputParts.push({
          type: 'video',
          mime_type: body.videoMimeType,
          data: body.videoBase64,
        });
        inputParts.push({
          type: 'text',
          text: instructionLines,
        });
      } else {
        const frames = Array.isArray(body.frames) ? body.frames : [];
        if (frames.length === 0) {
          res.status(400).json({ error: 'No sampled video frames were provided for analysis.' });
          return;
        }

        const boundedFrames = frames.slice(0, 72);
        inputParts.push({
          type: 'text',
          text: `${instructionLines} Below are ${boundedFrames.length} chronological frames sampled across the video with their exact timestamps in seconds:`,
        });

        for (const frame of boundedFrames) {
          inputParts.push({
            type: 'text',
            text: `Frame at ${Number(frame.timestampSec).toFixed(2)}s:`,
          });
          inputParts.push({
            type: 'image',
            mime_type: frame.mimeType || 'image/jpeg',
            data: frame.dataBase64,
          });
        }
      }

      const systemInstruction =
        task === 'auto-clips'
          ? `You are a senior short-form video producer. Skip intros, title sequences, sponsor/ad reads, and outros/credits, and extract clean ~${targetClipDurationSec}s standalone highlight clips with exact timestamps and recommended vertical framing.`
          : 'You are a precision video editor assistant. Identify distinct, non-overlapping, clip-worthy segments distributed across the video with accurate chronological startSec and endSec timestamps and concise titles and reasons.';

      const responseFormatSchema = {
        type: 'text' as const,
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            moments: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: {
                    type: 'string',
                    description: 'Concise 3-7 word title for this clip moment.',
                  },
                  startSec: {
                    type: 'number',
                    description: 'Start timestamp in seconds (>= 0).',
                  },
                  endSec: {
                    type: 'number',
                    description: 'End timestamp in seconds (> startSec and <= video duration).',
                  },
                  reason: {
                    type: 'string',
                    description: 'Brief 1-sentence reason why this moment is worth clipping.',
                  },
                  framingMode: {
                    type: 'string',
                    enum: ['crop', 'blur-fit', 'letterbox', 'split'],
                    description:
                      'Auto-frame hint: "crop" for tight single-subject shots, "split" for 2 separated speakers/subjects, "blur-fit" for wide shots over blurred background, or "letterbox" for wide cinematic/trailer shots or multi-subject edits where keeping the full frame with black bars looks cleanest.',
                  },
                  focusX: {
                    type: 'number',
                    description: 'Horizontal subject focus percentage from 0 (left) to 100 (right).',
                  },
                },
                required: ['title', 'startSec', 'endSec', 'reason', 'framingMode', 'focusX'],
              },
            },
          },
          required: ['moments'],
        },
      };

      const callModel = (modelName: string) =>
        ai.interactions.create({
          model: modelName,
          input: inputParts,
          system_instruction: systemInstruction,
          store: false,
          response_format: responseFormatSchema,
        });

      type AttemptSpec = {
        model: string;
        waitMsBefore: number;
        statusMessage?: string;
      };

      const attemptChain: AttemptSpec[] = [
        { model: PRIMARY_GEMINI_MODEL, waitMsBefore: 0 },
        {
          model: PRIMARY_GEMINI_MODEL,
          waitMsBefore: 2000,
          statusMessage: 'Model busy, retrying primary model after 2s...',
        },
        ...BACKUP_GEMINI_MODELS.map((backupModel) => ({
          model: backupModel,
          waitMsBefore: 0,
          statusMessage: `Model busy, retrying with backup (${backupModel})...`,
        })),
      ];

      let interaction: Awaited<ReturnType<typeof callModel>> | null = null;
      let modelUsed = PRIMARY_GEMINI_MODEL;
      let lastClassified: ReturnType<typeof classifyGeminiError> | null = null;

      for (const attempt of attemptChain) {
        if (attempt.statusMessage) {
          sendEvent({ type: 'status', message: attempt.statusMessage });
        }
        if (attempt.waitMsBefore > 0) {
          await sleep(attempt.waitMsBefore);
        }

        try {
          interaction = await callModel(attempt.model);
          modelUsed = attempt.model;
          lastClassified = null;
          break;
        } catch (attemptErr) {
          const classified = classifyGeminiError(attemptErr);
          lastClassified = classified;

          // Only retry / fall back on transient 503/429 high-demand errors or unavailable fallback model
          if (!classified.isTransientBusy && !classified.isModelUnavailable) {
            throw attemptErr;
          }
        }
      }

      if (!interaction) {
        const finalStatus = lastClassified?.status ?? 503;
        const finalErrorMsg = buildFriendlyBusyMessage(
          finalStatus,
          lastClassified?.message ?? 'Gemini models unavailable.'
        );
        if (useStream) {
          sendEvent({
            type: 'error',
            status: finalStatus,
            isTransientBusy: lastClassified?.isTransientBusy ?? true,
            error: finalErrorMsg,
          });
          res.end();
        } else {
          res.status(finalStatus).json({
            error: finalErrorMsg,
            isTransientBusy: lastClassified?.isTransientBusy ?? true,
          });
        }
        return;
      }

      const rawText = interaction.output_text?.trim() || '{}';
      let parsed: { moments?: unknown } = {};
      try {
        parsed = JSON.parse(rawText) as { moments?: unknown };
      } catch {
        const jsonMatch = rawText.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          parsed = JSON.parse(jsonMatch[0]) as { moments?: unknown };
        }
      }

      const moments = sanitizeMoments(parsed.moments, durationSec, targetMaxMoments);
      const resultPayload = {
        moments,
        analysisMode: mode,
        requestedCap: targetMaxMoments,
        modelUsed,
      };

      if (useStream) {
        sendEvent({ type: 'result', ...resultPayload });
        res.end();
      } else {
        res.json(resultPayload);
      }
    } catch (err) {
      const classified = classifyGeminiError(err);
      const friendly = buildFriendlyBusyMessage(classified.status, classified.message);
      if (useStream && streamStarted) {
        sendEvent({
          type: 'error',
          status: classified.status,
          isTransientBusy: classified.isTransientBusy,
          error: friendly,
        });
        res.end();
      } else {
        res.status(classified.status).json({
          error: friendly,
          isTransientBusy: classified.isTransientBusy,
        });
      }
    }
  });

  app.post('/api/transcribe', async (req, res) => {
    try {
      const body = (req.body || {}) as TranscribeRequestBody;
      const headerKey = req.header('x-gemini-api-key')?.trim();
      const apiKey = headerKey || SERVER_GEMINI_KEY;

      if (!apiKey) {
        res.status(400).json({
          error:
            'No Gemini API key is configured. Enter a Gemini API key in the AI Moments panel or set GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }

      const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
      const rawMime =
        typeof body.audioMimeType === 'string' && body.audioMimeType.trim()
          ? body.audioMimeType.trim().toLowerCase()
          : 'audio/mp3';
      const audioMimeType =
        rawMime === 'audio/mpeg' ? 'audio/mp3' : rawMime === 'audio/x-m4a' ? 'audio/mp4' : rawMime;
      const durationSec = Number(body.durationSec);

      if (!audioBase64) {
        res.status(400).json({ error: 'Missing audio data for transcription.' });
        return;
      }

      // Guard server-side before hitting Gemini API with oversized audio
      if (audioBase64.length > 16 * 1024 * 1024) {
        res.status(413).json({
          error: 'Audio chunk exceeded the 10 MB transcription limit (HTTP 413).',
          isPayloadTooLarge: true,
        });
        return;
      }

      const audioClient =
        headerKey || !sharedAudioAi
          ? new GoogleGenAI({
              apiKey,
              apiVersion: 'v1beta',
              httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
            })
          : sharedAudioAi;

      const attemptModels = [
        { model: TRANSCRIBE_MODEL, waitMs: 0 },
        { model: TRANSCRIBE_MODEL, waitMs: 2000 },
        { model: 'gemini-3.5-flash-lite', waitMs: 0 },
      ];

      let transcript = '';
      let modelUsed = TRANSCRIBE_MODEL;
      let lastErr: ReturnType<typeof classifyGeminiError> | null = null;

      for (const attempt of attemptModels) {
        if (attempt.waitMs > 0) {
          await sleep(attempt.waitMs);
        }
        try {
          const interaction = await audioClient.interactions.create({
            model: attempt.model,
            store: false,
            input: [
              {
                type: 'audio',
                data: audioBase64,
                mime_type: audioMimeType,
              },
              {
                type: 'text',
                text: 'Transcribe the spoken words accurately in plain text without commentary or speaker labels unless clearly needed.',
              },
            ],
          });
          transcript = (interaction.output_text ?? '').trim();
          modelUsed = attempt.model;
          lastErr = null;
          break;
        } catch (err) {
          const classified = classifyGeminiError(err);
          lastErr = classified;
          if (!classified.isTransientBusy && !classified.isModelUnavailable) {
            throw err;
          }
        }
      }

      if (lastErr) {
        res.status(lastErr.status).json({
          error: buildFriendlyBusyMessage(lastErr.status, lastErr.message),
          isTransientBusy: lastErr.isTransientBusy,
        });
        return;
      }

      const captions = buildCaptionLinesFromTranscript(transcript, durationSec);
      res.json({
        transcript,
        captions,
        modelUsed,
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.status).json({
        error: classified.message,
        isTransientBusy: classified.isTransientBusy,
      });
    }
  });

  if (IS_PRODUCTION) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ClipCut server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
