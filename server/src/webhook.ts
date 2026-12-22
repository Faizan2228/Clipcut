import crypto from 'node:crypto';
import net from 'node:net';

export interface WebhookPayload {
  event: 'job.completed' | 'job.failed' | 'job.cancelled';
  jobId: string;
  clipId: string;
  renderRevision?: number;
  keepOverride?: boolean;
  stage: string;
  outputUrl?: string;
  outputKey?: string;
  outputFilename?: string;
  outputSizeBytes?: number;
  outputDurationSec?: number;
  encoderUsed?: string;
  analyzerBackend?: 'sidecar' | 'heuristic';
  loudnessNormalized?: boolean;
  purgedRevisionsCount?: number;
  error?: string;
  timestamp: string;
}

function isBlockedPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  const ipType = net.isIP(h);
  if (ipType === 4) {
    const parts = h.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  }
  if (ipType === 6) {
    if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

export function signWebhookBody(rawBody: string, timestamp: string, secret: string): string {
  const mac = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
  return `sha256=${mac}`;
}

export function verifyWebhookSignature(
  rawBody: string,
  timestamp: string,
  signatureHeader: string,
  secret: string
): boolean {
  if (!secret || !signatureHeader || !timestamp) return false;
  const expected = signWebhookBody(rawBody, timestamp, secret);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHeader, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Sends a signed HMAC-SHA256 webhook when WEBHOOK_URL and WEBHOOK_SECRET are configured.
 * Enforces http/https and rejects private/loopback/metadata hosts to prevent SSRF.
 */
export async function sendSignedWebhook(payload: WebhookPayload): Promise<boolean> {
  const target = process.env.WEBHOOK_URL?.trim();
  const secret = process.env.WEBHOOK_SECRET?.trim();
  if (!target || !secret) return false;

  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }
  if (isBlockedPrivateHost(parsed.hostname)) {
    return false;
  }

  const rawBody = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = signWebhookBody(rawBody, timestamp, secret);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(parsed.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ClipCut-Timestamp': timestamp,
        'X-ClipCut-Signature': signature,
      },
      body: rawBody,
      signal: controller.signal,
    });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}
