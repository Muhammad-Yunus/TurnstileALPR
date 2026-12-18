import fs from 'fs';
import path from 'path';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  CreateBucketCommand,
} from '@aws-sdk/client-s3';
import type { BBox } from '../../shared/types.ts';
import { imageProcessor } from '../lib/imageProcessor.ts';
import { metricsRegistry } from '../lib/metrics.ts';
import { logger } from '../lib/logger.ts';

const LOCAL_OBJECT_ROOT = path.resolve(process.cwd(), 'data', 'rustfs_local');

export interface PlannedSnapshotKeys {
  fullObjectKey: string;
  plateObjectKey: string;
  fullFrameUrl: string;
  plateCropUrl: string;
}

export class RustFsStoragePipeline {
  private client: S3Client | null = null;
  private bucket: string;
  private s3Available = false;
  private reprobeTimer: NodeJS.Timeout | null = null;
  // Short-lived hot memory cache so UI never sees 404 while S3 upload finishes asynchronously
  private hotCache = new Map<string, { body: Buffer; expiresAt: number }>();

  constructor() {
    this.bucket = process.env.RUSTFS_BUCKET || 'turnstile-alpr-snapshots';
    const endpoint = process.env.RUSTFS_ENDPOINT;
    const accessKey = process.env.RUSTFS_ACCESS_KEY;
    const secretKey = process.env.RUSTFS_SECRET_KEY;

    fs.mkdirSync(LOCAL_OBJECT_ROOT, { recursive: true });

    if (endpoint && accessKey && secretKey) {
      this.client = new S3Client({
        endpoint,
        region: process.env.RUSTFS_REGION || 'us-east-1',
        credentials: {
          accessKeyId: accessKey,
          secretAccessKey: secretKey,
        },
        forcePathStyle: process.env.RUSTFS_FORCE_PATH_STYLE !== 'false',
      });
      void this.probeOrCreateBucket();
      this.reprobeTimer = setInterval(() => {
        if (!this.s3Available) {
          void this.probeOrCreateBucket();
        }
      }, 30_000);
      this.reprobeTimer.unref();
    }
  }

  public shutdown(): void {
    if (this.reprobeTimer) {
      clearInterval(this.reprobeTimer);
      this.reprobeTimer = null;
    }
    this.hotCache.clear();
  }

  private async probeOrCreateBucket(): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      if (!this.s3Available) {
        logger.info('rustfs', `Connected to S3 bucket "${this.bucket}"`, { persist: true });
      }
      this.s3Available = true;
    } catch {
      try {
        await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
        this.s3Available = true;
        logger.info('rustfs', `Created and connected S3 bucket "${this.bucket}"`, { persist: true });
      } catch (err) {
        this.s3Available = false;
        logger.info(
          'rustfs',
          `Remote S3 unreachable (${err instanceof Error ? err.message : 'connect failed'}); using local S3 mirror`
        );
      }
    }
  }

  public isS3Connected(): boolean {
    return this.s3Available;
  }

  public getBucketName(): string {
    return this.bucket;
  }

  private resolveSafeLocalPath(objectKey: string): string {
    const sanitized = objectKey.replace(/^\/+/, '');
    const resolved = path.resolve(LOCAL_OBJECT_ROOT, sanitized);
    if (!resolved.startsWith(LOCAL_OBJECT_ROOT + path.sep)) {
      throw new Error('Invalid object key path');
    }
    return resolved;
  }

  private setHotCache(key: string, body: Buffer): void {
    const now = Date.now();
    this.hotCache.set(key, { body, expiresAt: now + 30_000 });
    if (this.hotCache.size > 150) {
      for (const [k, v] of this.hotCache.entries()) {
        if (v.expiresAt < now || this.hotCache.size > 120) {
          this.hotCache.delete(k);
        }
      }
    }
  }

  public planSnapshotKeys(gateId: number, eventId: string): PlannedSnapshotKeys {
    const dateStr = new Date().toISOString().slice(0, 10);
    const baseKey = `gates/${gateId}/${dateStr}/${eventId}`;
    const fullObjectKey = `${baseKey}_full.jpg`;
    const plateObjectKey = `${baseKey}_plate.jpg`;
    return {
      fullObjectKey,
      plateObjectKey,
      fullFrameUrl: `/api/storage/object?key=${encodeURIComponent(fullObjectKey)}`,
      plateCropUrl: `/api/storage/object?key=${encodeURIComponent(plateObjectKey)}`,
    };
  }

  public async uploadSnapshotPair(params: {
    gateId: number;
    eventId: string;
    fullFrameBuffer: Buffer;
    plateBbox: BBox;
    prePlanned?: PlannedSnapshotKeys;
    traceId?: string;
  }): Promise<{ fullFrameKey: string; plateCropKey: string }> {
    const keys = params.prePlanned ?? this.planSnapshotKeys(params.gateId, params.eventId);

    // Seed hot memory cache immediately so UI renders full frame even before background S3 finishes
    this.setHotCache(keys.fullObjectKey, params.fullFrameBuffer);

    const plateCrop = await imageProcessor.cropJpeg(
      params.gateId,
      params.fullFrameBuffer,
      params.plateBbox,
      { minW: 32, minH: 16, quality: 88 }
    );
    this.setHotCache(keys.plateObjectKey, plateCrop.buffer);

    metricsRegistry.counters.rustfsUploadsTotal++;
    await Promise.all([
      this.putObject(keys.fullObjectKey, params.fullFrameBuffer, 'image/jpeg', params.traceId),
      this.putObject(keys.plateObjectKey, plateCrop.buffer, 'image/jpeg', params.traceId),
    ]);

    return {
      fullFrameKey: keys.fullFrameUrl,
      plateCropKey: keys.plateCropUrl,
    };
  }

  private async putObject(
    key: string,
    body: Buffer,
    contentType: string,
    traceId?: string
  ): Promise<void> {
    if (this.client && this.s3Available) {
      try {
        await this.client.send(
          new PutObjectCommand({
            Bucket: this.bucket,
            Key: key,
            Body: body,
            ContentType: contentType,
          })
        );
        return;
      } catch (err) {
        this.s3Available = false;
        metricsRegistry.counters.rustfsFailures++;
        logger.warn(
          'rustfs',
          `S3 upload failed (${err instanceof Error ? err.message : String(err)}); falling back to local mirror`,
          { traceId }
        );
      }
    }

    const localPath = this.resolveSafeLocalPath(key);
    await fs.promises.mkdir(path.dirname(localPath), { recursive: true });
    await fs.promises.writeFile(localPath, body);
  }

  public async getObject(key: string): Promise<{ body: Buffer; contentType: string } | null> {
    const cached = this.hotCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return { body: cached.body, contentType: 'image/jpeg' };
    }

    if (this.client && this.s3Available) {
      try {
        const res = await this.client.send(
          new GetObjectCommand({ Bucket: this.bucket, Key: key })
        );
        if (res.Body) {
          const chunks: Uint8Array[] = [];
          for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
            chunks.push(chunk);
          }
          return {
            body: Buffer.concat(chunks),
            contentType: res.ContentType || 'image/jpeg',
          };
        }
      } catch {
        // Fallback to local mirror
      }
    }

    try {
      const localPath = this.resolveSafeLocalPath(key);
      if (fs.existsSync(localPath)) {
        const body = await fs.promises.readFile(localPath);
        return { body, contentType: 'image/jpeg' };
      }
    } catch {
      return null;
    }
    return null;
  }

  public async pruneExpiredLocalObjects(): Promise<number> {
    const retentionDays = Math.max(1, Number(process.env.SNAPSHOT_RETENTION_DAYS || 30));
    const cutoffMs = Date.now() - retentionDays * 86_400_000;
    let removed = 0;

    const walk = async (dir: string): Promise<void> => {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
          const remaining = await fs.promises.readdir(full).catch(() => []);
          if (remaining.length === 0) {
            await fs.promises.rmdir(full).catch(() => null);
          }
        } else {
          const stat = await fs.promises.stat(full).catch(() => null);
          if (stat && stat.mtimeMs < cutoffMs) {
            await fs.promises.unlink(full).catch(() => null);
            removed++;
          }
        }
      }
    };

    await walk(LOCAL_OBJECT_ROOT);
    if (removed > 0) {
      logger.info('rustfs', `Retention cleanup removed ${removed} expired snapshot files`);
    }
    return removed;
  }
}

export const rustFsPipeline = new RustFsStoragePipeline();
