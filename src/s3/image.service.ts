// ─── S3 Image Service ───────────────────────────────────────────────────────
// Upload / delete product images in S3. Mirrors the NestJS S3UploadService.

import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import axios from 'axios';
import * as crypto from 'crypto';
import { ImageMeta } from '../utils/helpers';

const MAX_IMAGE_SIZE_MB = 10;
const MAX_IMAGE_SIZE_BYTES = MAX_IMAGE_SIZE_MB * 1024 * 1024;

let s3Client: S3Client | null = null;

function getS3Client(): S3Client {
  if (s3Client) return s3Client;

  const config: any = {
    region: requireEnv('AWS_REGION'),
  };

  // Use explicit credentials if provided (local dev / Lambda env vars)
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
  if (accessKeyId && secretAccessKey) {
    config.credentials = { accessKeyId, secretAccessKey };
  }

  s3Client = new S3Client(config);

  return s3Client;
}

function getBucket(): string {
  return requireEnv('AWS_S3_BUCKET_NAME');
}

function getRegion(): string {
  return requireEnv('AWS_REGION');
}

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`Missing required env: ${key}`);
  return value;
}

// ─── Public API ─────────────────────────────────────────────────────────────

export interface S3UploadResult {
  s3Url: string;
  s3Key: string;
  imageHash: string;
  skipped: boolean;
}

/**
 * Download an image from a URL and upload it to S3.
 * If `existingHash` is provided and matches, the upload is skipped.
 */
export async function uploadImageFromUrl(
  imageUrl: string,
  itemId: string,
  zohoToken?: string,
  existingHash?: string,
): Promise<S3UploadResult> {
  console.log(`⬇️  [S3] Downloading image for item ${itemId}`);

  const response = await axios.get<ArrayBuffer>(imageUrl, {
    responseType: 'arraybuffer',
    headers: zohoToken
      ? { Authorization: `Zoho-oauthtoken ${zohoToken}` }
      : {},
    maxContentLength: MAX_IMAGE_SIZE_BYTES,
    maxBodyLength: MAX_IMAGE_SIZE_BYTES,
    timeout: 30_000,
  });

  const buffer = Buffer.from(response.data);

  if (buffer.length > MAX_IMAGE_SIZE_BYTES) {
    throw new Error(
      `Image too large: ${(buffer.length / 1024 / 1024).toFixed(2)} MB (max ${MAX_IMAGE_SIZE_MB} MB)`,
    );
  }

  // ── Hash ──────────────────────────────────────────────────────
  const imageHash = crypto.createHash('md5').update(buffer).digest('hex');
  const contentType = response.headers['content-type'] as string | undefined;
  const ext = safeExtension(contentType);
  const bucket = getBucket();
  const region = getRegion();
  const s3Key = `products/${itemId}.${ext}`;
  const s3Url = `https://${bucket}.s3.${region}.amazonaws.com/${s3Key}`;

  // ── Skip if unchanged ────────────────────────────────────────
  if (
    existingHash &&
    existingHash === imageHash &&
    (await fileExists(s3Key))
  ) {
    console.log(`⏭️  [S3] Image unchanged — skipping upload for ${itemId}`);
    return { s3Url, s3Key, imageHash, skipped: true };
  }

  // ── Upload ───────────────────────────────────────────────────
  await getS3Client().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: s3Key,
      Body: buffer,
      ContentType: contentType ?? 'image/jpeg',
    }),
  );

  console.log(`✅ [S3] Uploaded ${s3Key}`);
  return { s3Url, s3Key, imageHash, skipped: false };
}

/**
 * Delete an image from S3 by key.
 */
export async function deleteImage(s3Key: string): Promise<void> {
  if (!s3Key) return;

  if (!(await fileExists(s3Key))) {
    console.warn(`⚠️  [S3] Object not found — skipping delete: ${s3Key}`);
    return;
  }

  await getS3Client().send(
    new DeleteObjectCommand({ Bucket: getBucket(), Key: s3Key }),
  );

  console.log(`🗑️  [S3] Deleted ${s3Key}`);
}

/**
 * Sync image for a Zoho item: download from Zoho → upload to S3.
 * Returns ImageMeta if successful, null if no image exists.
 */
export async function syncImageForItem(
  itemId: string,
  zohoImageName: string | undefined | null,
  existingImage: ImageMeta | null,
  imageUrl: string,
  zohoToken: string,
): Promise<ImageMeta | null> {
  if (!zohoImageName) {
    // No image in Zoho — delete the existing one if any
    if (existingImage?.image_s3_key) {
      await safeDelete(existingImage.image_s3_key);
    }
    return null;
  }

  // Check if image name changed (force re-upload)
  const imageNameChanged = existingImage?.image_name !== zohoImageName;
  const existingHashToCheck = imageNameChanged
    ? undefined
    : existingImage?.image_hash;

  const uploadResult = await uploadImageFromUrl(
    imageUrl,
    itemId,
    zohoToken,
    existingHashToCheck,
  );

  // Delete old S3 object if image actually changed
  if (
    !uploadResult.skipped &&
    imageNameChanged &&
    existingImage?.image_s3_key
  ) {
    await safeDelete(existingImage.image_s3_key);
  }

  // Unchanged — return existing
  if (uploadResult.skipped && existingImage) {
    return existingImage;
  }

  return {
    image_url: uploadResult.s3Url,
    image_s3_key: uploadResult.s3Key,
    image_hash: uploadResult.imageHash,
    image_name: zohoImageName,
    image_last_synced_at: new Date(),
  };
}

// ─── Private Helpers ────────────────────────────────────────────────────────

async function fileExists(key: string): Promise<boolean> {
  try {
    await getS3Client().send(
      new HeadObjectCommand({ Bucket: getBucket(), Key: key }),
    );
    return true;
  } catch {
    return false;
  }
}

async function safeDelete(s3Key: string): Promise<void> {
  try {
    await deleteImage(s3Key);
  } catch (err: any) {
    console.warn(`⚠️  [S3] Delete failed for ${s3Key}: ${err.message}`);
  }
}

function safeExtension(contentType?: string): string {
  if (!contentType) return 'jpg';
  const raw = contentType.split('/')[1]?.split(';')[0]?.toLowerCase() ?? '';
  const allowed: Record<string, string> = {
    jpg: 'jpg',
    jpeg: 'jpg',
    png: 'png',
    webp: 'webp',
    gif: 'gif',
  };
  return allowed[raw] ?? 'jpg';
}
