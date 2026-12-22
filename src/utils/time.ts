export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.min(Math.max(value, min), max);
}

export function roundSeconds(value: number): number {
  return Math.round(value * 100) / 100;
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.00';
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  const minsStr = String(mins).padStart(2, '0');
  const secsStr = secs.toFixed(2).padStart(5, '0');
  return `${minsStr}:${secsStr}`;
}

export function formatShortTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const totalSecs = Math.floor(seconds);
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  return `${value.toFixed(exp === 0 ? 0 : 1)} ${units[exp]}`;
}

export function buildClipFilename(
  originalName: string,
  start: number,
  end: number,
  extension = 'mp4'
): string {
  const baseName = originalName.replace(/\.[^/.]+$/, '') || 'video';
  const safeBase = baseName.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'video';
  const startLabel = start.toFixed(1).replace('.', '_');
  const endLabel = end.toFixed(1).replace('.', '_');
  return `${safeBase}_clip_${startLabel}s-${endLabel}s.${extension}`;
}

export function getFileExtension(filename: string): string {
  const clean = filename.split('?')[0].split('#')[0];
  const match = clean.match(/\.([a-zA-Z0-9]+)$/);
  return match ? match[1].toLowerCase() : 'mp4';
}

export function extractFilenameFromUrl(rawUrl: string, mimeType?: string): string {
  try {
    const parsed = new URL(rawUrl);
    const segment = parsed.pathname.split('/').filter(Boolean).pop();
    if (segment && /\.[a-zA-Z0-9]{2,5}$/.test(segment)) {
      return decodeURIComponent(segment);
    }
  } catch {
    // Fallback to generic filename below
  }
  const ext = mimeType?.split('/')[1]?.split(';')[0] || 'mp4';
  return `remote_video.${ext === 'quicktime' ? 'mov' : ext}`;
}
