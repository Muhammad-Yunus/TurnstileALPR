import os from 'os';
import { spawn } from 'child_process';
import { Worker } from 'worker_threads';
import type { BBox } from '../../shared/types.ts';
import { logger } from './logger.ts';

interface PendingTask {
  slot: number;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

class ImageWorkerPool {
  private workers: Array<Worker | null> = [];
  private poolSize: number;
  private nextId = 1;
  private pending = new Map<number, PendingTask>();
  private shuttingDown = false;

  constructor() {
    this.poolSize = Math.min(4, Math.max(2, os.cpus().length - 1));
  }

  private rejectSlotTasks(slot: number, reason: string): void {
    for (const [id, entry] of this.pending.entries()) {
      if (entry.slot === slot) {
        clearTimeout(entry.timer);
        this.pending.delete(id);
        entry.reject(new Error(reason));
      }
    }
  }

  private getWorkerForGate(gateId: number): { slot: number; worker: Worker } {
    const slot = Math.abs(gateId) % this.poolSize;
    const existing = this.workers[slot];
    if (existing) return { slot, worker: existing };

    const workerUrl = new URL('../workers/imageWorker.mjs', import.meta.url);
    const worker = new Worker(workerUrl);

    worker.on('message', (msg: { id: number; ok: boolean; result?: unknown; error?: string }) => {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error || 'Image worker task failed'));
      }
    });

    worker.on('error', (err) => {
      logger.error('image-worker', `Worker slot ${slot} error: ${err.message}`);
      this.workers[slot] = null;
      this.rejectSlotTasks(slot, `Worker slot ${slot} error: ${err.message}`);
    });

    worker.on('exit', (code) => {
      this.workers[slot] = null;
      if (!this.shuttingDown && code !== 0) {
        logger.warn('image-worker', `Worker slot ${slot} exited unexpectedly (code ${code})`);
      }
      this.rejectSlotTasks(slot, `Worker slot ${slot} exited (code ${code})`);
    });

    this.workers[slot] = worker;
    return { slot, worker };
  }

  private dispatch<T>(gateId: number, payload: Record<string, unknown>, timeoutMs = 4000): Promise<T> {
    if (this.shuttingDown) {
      return Promise.reject(new Error('Image worker pool is shutting down'));
    }
    const id = this.nextId++;
    const { slot, worker } = this.getWorkerForGate(gateId);

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Image worker timeout after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, {
        slot,
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      worker.postMessage({ id, gateId, ...payload });
    });
  }

  public async evaluateMotion(
    gateId: number,
    jpegBuffer: Buffer,
    thresholdPct = Number(process.env.MOTION_THRESHOLD_PCT || 2.2)
  ): Promise<{ changed: boolean; deltaPct: number; width: number; height: number }> {
    return this.dispatch(gateId, {
      type: 'motion',
      jpegBytes: jpegBuffer,
      thresholdPct,
    });
  }

  public async cropJpeg(
    gateId: number,
    jpegBuffer: Buffer,
    bbox: BBox,
    options?: { minW?: number; minH?: number; quality?: number }
  ): Promise<{ didCrop: boolean; buffer: Buffer }> {
    try {
      const res = await this.dispatch<{ didCrop: boolean; buffer: Uint8Array }>(gateId, {
        type: 'crop',
        jpegBytes: jpegBuffer,
        bbox,
        minW: options?.minW ?? 32,
        minH: options?.minH ?? 16,
        quality: options?.quality ?? 90,
      });
      return {
        didCrop: res.didCrop,
        buffer: Buffer.isBuffer(res.buffer) ? res.buffer : Buffer.from(res.buffer),
      };
    } catch {
      return { didCrop: false, buffer: jpegBuffer };
    }
  }

  public resetGateMotion(gateId: number): void {
    const slot = Math.abs(gateId) % this.poolSize;
    if (!this.workers[slot]) return;
    void this.dispatch(gateId, { type: 'resetGate' }).catch(() => null);
  }

  public async normalizeUploadedImageToJpeg(rawBuffer: Buffer): Promise<Buffer> {
    if (!rawBuffer || rawBuffer.length < 12) {
      throw new Error('Uploaded image payload is empty or corrupted');
    }

    // Fast path: JPEG magic bytes FF D8 FF
    if (rawBuffer[0] === 0xff && rawBuffer[1] === 0xd8 && rawBuffer[2] === 0xff) {
      return rawBuffer;
    }

    const isPng =
      rawBuffer[0] === 0x89 &&
      rawBuffer[1] === 0x50 &&
      rawBuffer[2] === 0x4e &&
      rawBuffer[3] === 0x47;
    const isWebp =
      rawBuffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      rawBuffer.subarray(8, 12).toString('ascii') === 'WEBP';
    const isBmp = rawBuffer[0] === 0x42 && rawBuffer[1] === 0x4d;

    if (!isPng && !isWebp && !isBmp) {
      throw new Error('Unsupported image format. Expected JPEG, PNG, or WebP bytes.');
    }

    return new Promise<Buffer>((resolve, reject) => {
      const proc = spawn(
        'ffmpeg',
        ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '3', 'pipe:1'],
        { stdio: ['pipe', 'pipe', 'pipe'], shell: false }
      );

      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      const timeout = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // Ignore
        }
        reject(new Error('Image normalization timeout'));
      }, 5000);

      proc.stdout.on('data', (chunk: Buffer) => outChunks.push(chunk));
      proc.stderr.on('data', (chunk: Buffer) => errChunks.push(chunk));

      proc.on('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });

      proc.on('close', (code) => {
        clearTimeout(timeout);
        const result = Buffer.concat(outChunks);
        if (code !== 0 || result.length < 16) {
          const msg = Buffer.concat(errChunks).toString('utf8').trim();
          reject(new Error(msg || `Failed to convert uploaded image to JPEG (code ${code})`));
          return;
        }
        resolve(result);
      });

      proc.stdin.on('error', () => {});
      proc.stdin.write(rawBuffer);
      proc.stdin.end();
    });
  }

  public async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Server shutting down'));
      this.pending.delete(id);
    }
    await Promise.all(
      this.workers.map(async (w) => {
        if (w) await w.terminate().catch(() => 0);
      })
    );
    this.workers = [];
  }
}

export const imageProcessor = new ImageWorkerPool();
