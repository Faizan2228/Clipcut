import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const BUCKET = process.env.S3_BUCKET ?? '';
const PRESIGN_TTL = Math.max(60, Math.min(3600, Number(process.env.PRESIGN_TTL_SECONDS) || 900));

let cachedClient: S3Client | null = null;

export function getS3Client(): S3Client {
  if (cachedClient) return cachedClient;
  const endpoint = process.env.S3_ENDPOINT?.trim() || undefined;
  const region = process.env.S3_REGION?.trim() || 'auto';
  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim() ?? '';
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim() ?? '';

  if (!BUCKET || !accessKeyId || !secretAccessKey) {
    throw new Error('S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY must be set.');
  }

  cachedClient = new S3Client({
    region,
    endpoint,
    forcePathStyle: Boolean(endpoint),
    credentials: { accessKeyId, secretAccessKey },
  });
  return cachedClient;
}

export async function initMultipartUpload(params: {
  sourceKey: string;
  contentType: string;
  sizeBytes: number;
  partSizeBytes?: number;
}): Promise<{
  uploadId: string;
  sourceKey: string;
  partSizeBytes: number;
  parts: Array<{ partNumber: number; url: string }>;
}> {
  const s3 = getS3Client();
  const partSizeBytes = Math.max(5 * 1024 * 1024, params.partSizeBytes ?? 8 * 1024 * 1024);
  const totalParts = Math.max(1, Math.ceil(params.sizeBytes / partSizeBytes));

  const createRes = await s3.send(
    new CreateMultipartUploadCommand({
      Bucket: BUCKET,
      Key: params.sourceKey,
      ContentType: params.contentType || 'video/mp4',
    })
  );

  if (!createRes.UploadId) {
    throw new Error('Object storage did not return an UploadId.');
  }

  const parts: Array<{ partNumber: number; url: string }> = [];
  for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
    const url = await getSignedUrl(
      s3,
      new UploadPartCommand({
        Bucket: BUCKET,
        Key: params.sourceKey,
        UploadId: createRes.UploadId,
        PartNumber: partNumber,
      }),
      { expiresIn: PRESIGN_TTL }
    );
    parts.push({ partNumber, url });
  }

  return {
    uploadId: createRes.UploadId,
    sourceKey: params.sourceKey,
    partSizeBytes,
    parts,
  };
}

export async function completeMultipartUpload(params: {
  sourceKey: string;
  uploadId: string;
  parts: Array<{ partNumber: number; eTag: string }>;
}): Promise<void> {
  const s3 = getS3Client();
  const sorted = [...params.parts].sort((a, b) => a.partNumber - b.partNumber);
  await s3.send(
    new CompleteMultipartUploadCommand({
      Bucket: BUCKET,
      Key: params.sourceKey,
      UploadId: params.uploadId,
      MultipartUpload: {
        Parts: sorted.map((p) => ({
          PartNumber: p.partNumber,
          ETag: p.eTag.startsWith('"') ? p.eTag : `"${p.eTag}"`,
        })),
      },
    })
  );
}

export async function abortMultipartUpload(params: {
  sourceKey: string;
  uploadId: string;
}): Promise<void> {
  const s3 = getS3Client();
  await s3.send(
    new AbortMultipartUploadCommand({
      Bucket: BUCKET,
      Key: params.sourceKey,
      UploadId: params.uploadId,
    })
  );
}

export async function downloadObjectToFile(key: string, destPath: string): Promise<void> {
  const s3 = getS3Client();
  const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  if (!res.Body) {
    throw new Error(`Object ${key} has an empty body.`);
  }
  await pipeline(res.Body as Readable, createWriteStream(destPath));
}

export async function uploadFileToObject(params: {
  key: string;
  filePath: string;
  contentType: string;
}): Promise<void> {
  const s3 = getS3Client();
  await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: params.key,
      Body: createReadStream(params.filePath),
      ContentType: params.contentType,
    })
  );
}

export async function presignDownloadUrl(key: string, filename: string): Promise<string> {
  const s3 = getS3Client();
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  return getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: BUCKET,
      Key: key,
      ResponseContentDisposition: `attachment; filename="${safeName}"`,
    }),
    { expiresIn: PRESIGN_TTL }
  );
}

export async function deleteObjectsByPrefix(prefix: string): Promise<number> {
  const s3 = getS3Client();
  let deleted = 0;
  let token: string | undefined;

  do {
    const listed = await s3.send(
      new ListObjectsV2Command({
        Bucket: BUCKET,
        Prefix: prefix,
        ContinuationToken: token,
      })
    );
    const keys = (listed.Contents ?? [])
      .map((obj) => obj.Key)
      .filter((k): k is string => Boolean(k));

    if (keys.length > 0) {
      await s3.send(
        new DeleteObjectsCommand({
          Bucket: BUCKET,
          Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
        })
      );
      deleted += keys.length;
    }
    token = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (token);

  return deleted;
}

export async function deleteSingleObject(key: string): Promise<void> {
  const s3 = getS3Client();
  await s3.send(
    new DeleteObjectsCommand({
      Bucket: BUCKET,
      Delete: { Objects: [{ Key: key }], Quiet: true },
    })
  );
}

/**
 * Removes superseded `${clipId}/rev-<old>.mp4` artifacts after the newest revision
 * has been uploaded cleanly, ensuring Reels Feed and downloads only expose the latest revision.
 */
export async function purgeSupersededRevisionObjects(
  clipId: string,
  keepKey: string
): Promise<number> {
  const safeClipId = clipId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  if (!safeClipId || safeClipId === '.' || safeClipId === '..') return 0;
  const prefix = `${safeClipId}/rev-`;
  const s3 = getS3Client();
  let deleted = 0;
  let token: string | undefined;

  do {
    const listed = await s3.send(
      new ListObjectsV2Command({
        Bucket: BUCKET,
        Prefix: prefix,
        ContinuationToken: token,
      })
    );
    const staleKeys = (listed.Contents ?? [])
      .map((obj) => obj.Key)
      .filter((k): k is string => Boolean(k && k !== keepKey && k.endsWith('.mp4')));

    if (staleKeys.length > 0) {
      await s3.send(
        new DeleteObjectsCommand({
          Bucket: BUCKET,
          Delete: { Objects: staleKeys.map((Key) => ({ Key })), Quiet: true },
        })
      );
      deleted += staleKeys.length;
    }
    token = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (token);

  return deleted;
}
