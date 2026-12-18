import { GoogleGenAI } from '@google/genai';
import type { BBox, GateRecord, VehicleTelemetry } from '../../shared/types.ts';
import type { FrameSample } from './rtsp.ts';
import { imageProcessor } from '../lib/imageProcessor.ts';
import { plateTracker } from '../lib/plateTracker.ts';
import { metricsRegistry } from '../lib/metrics.ts';
import { logger } from '../lib/logger.ts';

export interface VehicleDetectionResult {
  vehicleDetected: boolean;
  vehicleType: string;
  vehicleColorHex: string;
  vehicleBbox: BBox;
  dimensions: { lengthM: number; widthM: number; heightM: number };
  speedKmh: number;
  colorConfidence: number;
  vehicleRoiJpeg: Buffer;
  roiWasCropped: boolean;
}

export interface PlateOcrResult {
  plateDetected: boolean;
  plateNumber: string;
  plateBbox: BBox;
  ocrConfidence: number;
  matchScore: number;
  platePosition: { x: number; y: number; z: number };
}

export interface CombinedInferenceResult {
  detected: boolean;
  reason?: string;
  vehicle?: VehicleDetectionResult;
  plate?: PlateOcrResult;
  telemetry?: VehicleTelemetry;
  latencyMs: number;
  inferencePath?: string;
}

let cachedGeminiClient: { key: string; client: GoogleGenAI } | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY or ALPR_ENGINE_URL must be configured to run real ALPR inference'
    );
  }
  if (!cachedGeminiClient || cachedGeminiClient.key !== apiKey) {
    cachedGeminiClient = {
      key: apiKey,
      client: new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      }),
    };
  }
  return cachedGeminiClient.client;
}

function clampBbox(box: Partial<BBox> | undefined, fallback: BBox): BBox {
  const x = Math.max(0, Math.min(990, Math.round(Number(box?.x ?? fallback.x))));
  const y = Math.max(0, Math.min(990, Math.round(Number(box?.y ?? fallback.y))));
  const w = Math.max(10, Math.min(1000 - x, Math.round(Number(box?.w ?? fallback.w))));
  const h = Math.max(10, Math.min(1000 - y, Math.round(Number(box?.h ?? fallback.h))));
  return { x, y, w, h };
}

function sanitizePlateStr(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 16);
}

function safeParseJson<T>(rawText: string | undefined): T {
  const text = (rawText || '{}')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '');
  return JSON.parse(text) as T;
}

function isRetryableError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('503') ||
    msg.includes('resource_exhausted') ||
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout')
  );
}

async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function withHardTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

class InferenceSemaphore {
  private active = 0;
  private waitQueue: Array<{ resolve: () => void; reject: (err: Error) => void; timer: NodeJS.Timeout }> = [];
  private readonly maxQueueSize = 24;
  private readonly acquireTimeoutMs = 15_000;

  private getLimit(): number {
    const limit = Math.max(1, Number(process.env.MAX_CONCURRENT_INFERENCE || 4));
    metricsRegistry.maxConcurrentInference = limit;
    return limit;
  }

  public async acquire(): Promise<void> {
    const limit = this.getLimit();
    if (this.active < limit) {
      this.active++;
      metricsRegistry.inFlightInference = this.active;
      return;
    }
    if (this.waitQueue.length >= this.maxQueueSize) {
      throw new Error(`Inference queue saturated (${this.maxQueueSize} waiting); frame dropped`);
    }
    await new Promise<void>((resolve, reject) => {
      const entry = {
        resolve: () => {
          clearTimeout(entry.timer);
          resolve();
        },
        reject: (err: Error) => {
          clearTimeout(entry.timer);
          reject(err);
        },
        timer: setTimeout(() => {
          const idx = this.waitQueue.indexOf(entry);
          if (idx !== -1) this.waitQueue.splice(idx, 1);
          reject(new Error(`Inference semaphore acquire timed out after ${this.acquireTimeoutMs}ms`));
        }, this.acquireTimeoutMs),
      };
      this.waitQueue.push(entry);
    });
    this.active++;
    metricsRegistry.inFlightInference = this.active;
  }

  public release(): void {
    this.active = Math.max(0, this.active - 1);
    metricsRegistry.inFlightInference = this.active;
    const next = this.waitQueue.shift();
    if (next) next.resolve();
  }
}

class InferenceCircuitBreaker {
  private consecutiveFailures = 0;
  private openedAt = 0;
  private state: 'CLOSED' | 'OPEN' | 'HALF_OPEN' = 'CLOSED';
  private readonly failureThreshold = 5;
  private readonly resetCooldownMs = 20_000;

  public canExecute(): boolean {
    if (this.state === 'CLOSED') return true;
    if (this.state === 'OPEN') {
      if (Date.now() - this.openedAt >= this.resetCooldownMs) {
        this.state = 'HALF_OPEN';
        metricsRegistry.circuitBreakerState = 'HALF_OPEN';
        return true;
      }
      return false;
    }
    return true;
  }

  public recordSuccess(): void {
    this.consecutiveFailures = 0;
    if (this.state !== 'CLOSED') {
      this.state = 'CLOSED';
      metricsRegistry.circuitBreakerState = 'CLOSED';
    }
  }

  public recordFailure(traceId: string, errMsg: string): void {
    this.consecutiveFailures++;
    if (this.consecutiveFailures >= this.failureThreshold && this.state !== 'OPEN') {
      this.state = 'OPEN';
      this.openedAt = Date.now();
      metricsRegistry.circuitBreakerState = 'OPEN';
      logger.error('inference', `Circuit breaker OPENED after ${this.consecutiveFailures} failures: ${errMsg}`, {
        traceId,
      });
    }
  }
}

export class DecoupledInferencePipeline {
  private semaphore = new InferenceSemaphore();
  private breaker = new InferenceCircuitBreaker();

  private async withRetryAndBreaker<T>(
    traceId: string,
    gate: GateRecord,
    fn: () => Promise<T>
  ): Promise<T> {
    if (!this.breaker.canExecute()) {
      throw new Error('Inference circuit breaker OPEN due to upstream Vision/ALPR failures');
    }

    const maxAttempts = 3;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const result = await fn();
        this.breaker.recordSuccess();
        return result;
      } catch (err) {
        lastErr = err;
        if (attempt < maxAttempts && isRetryableError(err)) {
          metricsRegistry.counters.inferenceRetries++;
          const delayMs = 350 * Math.pow(2, attempt - 1) + Math.round(Math.random() * 150);
          logger.warn('inference', `Transient upstream error (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms`, {
            traceId,
            gateId: gate.id,
            gateCode: gate.code,
            context: { error: err instanceof Error ? err.message : String(err) },
          });
          await sleep(delayMs);
          continue;
        }
        break;
      }
    }

    const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
    this.breaker.recordFailure(traceId, msg);
    throw lastErr;
  }

  private async runExternalEngine(
    sample: FrameSample,
    gate: GateRecord
  ): Promise<CombinedInferenceResult> {
    const started = performance.now();
    const externalUrl = process.env.ALPR_ENGINE_URL!.trim().replace(/\/+$/, '');

    // Stage 1: External Vehicle Detector
    const vRes = await fetch(`${externalUrl}/detect-vehicle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gateId: sample.gateId,
        imageBase64: sample.jpegBuffer.toString('base64'),
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!vRes.ok) {
      throw new Error(`External ALPR vehicle detector returned HTTP ${vRes.status}`);
    }
    const vData = (await vRes.json()) as {
      vehicleDetected: boolean;
      vehicleType?: string;
      vehicleColorHex?: string;
      vehicleBbox?: BBox;
      dimensions?: { lengthM: number; widthM: number; heightM: number };
      speedKmh?: number;
      colorConfidence?: number;
    };

    if (!vData.vehicleDetected) {
      return {
        detected: false,
        reason: 'No vehicle detected in frame',
        latencyMs: Math.round(performance.now() - started),
        inferencePath: 'external-engine',
      };
    }

    const vehicleBbox = clampBbox(vData.vehicleBbox, { x: 200, y: 200, w: 500, h: 500 });
    const roiCrop = await imageProcessor.cropJpeg(gate.id, sample.jpegBuffer, vehicleBbox, {
      minW: 64,
      minH: 48,
      quality: 90,
    });

    // Stage 2: External Plate OCR on Worker-Cropped Vehicle ROI
    const pRes = await fetch(`${externalUrl}/detect-plate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: roiCrop.buffer.toString('base64'),
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!pRes.ok) {
      throw new Error(`External ALPR plate OCR returned HTTP ${pRes.status}`);
    }
    const pData = (await pRes.json()) as {
      plateDetected: boolean;
      plateNumber?: string;
      plateBboxInRoi?: BBox;
      ocrConfidence?: number;
    };

    const cleanPlate = sanitizePlateStr(pData.plateNumber);
    if (!pData.plateDetected || cleanPlate.length < 2) {
      return {
        detected: false,
        reason: `Vehicle (${vData.vehicleType || 'Vehicle'}) detected, but no legible license plate found`,
        latencyMs: Math.round(performance.now() - started),
        inferencePath: 'external-engine',
      };
    }

    const roiBox = clampBbox(pData.plateBboxInRoi, { x: 350, y: 650, w: 220, h: 90 });
    const plateBbox = roiCrop.didCrop
      ? {
          x: Math.round(vehicleBbox.x + (roiBox.x / 1000) * vehicleBbox.w),
          y: Math.round(vehicleBbox.y + (roiBox.y / 1000) * vehicleBbox.h),
          w: Math.max(16, Math.round((roiBox.w / 1000) * vehicleBbox.w)),
          h: Math.max(12, Math.round((roiBox.h / 1000) * vehicleBbox.h)),
        }
      : roiBox;

    const rawConf = Math.max(0, Math.min(1, Number(pData.ocrConfidence ?? 0.92)));
    const tracked = plateTracker.recordAndEstimate({
      gateId: gate.id,
      plateNumber: cleanPlate,
      ocrConfidence: rawConf,
      vehicleBbox,
    });

    const speedKmh = vData.speedKmh && vData.speedKmh > 0 ? vData.speedKmh : tracked.speedKmh;
    const vehicle: VehicleDetectionResult = {
      vehicleDetected: true,
      vehicleType: (vData.vehicleType || 'Vehicle').slice(0, 48),
      vehicleColorHex: /^#[0-9A-Fa-f]{6}$/.test(vData.vehicleColorHex || '')
        ? vData.vehicleColorHex!.toUpperCase()
        : '#2B2D30',
      vehicleBbox,
      dimensions: vData.dimensions ?? { lengthM: 4.5, widthM: 1.8, heightM: 1.5 },
      speedKmh,
      colorConfidence: Math.max(0, Math.min(100, Math.round(vData.colorConfidence ?? 95))),
      vehicleRoiJpeg: roiCrop.buffer,
      roiWasCropped: roiCrop.didCrop,
    };

    const plate: PlateOcrResult = {
      plateDetected: true,
      plateNumber: tracked.consensusPlate,
      plateBbox,
      ocrConfidence: tracked.consensusConfidence,
      matchScore: Math.round(tracked.consensusConfidence * 100),
      platePosition: {
        x: Number((plateBbox.x / 8).toFixed(1)),
        y: Number(((plateBbox.y - 500) / 50).toFixed(1)),
        z: Number((10 + (1000 - plateBbox.w) / 100).toFixed(1)),
      },
    };

    const latencyMs = Math.max(1, Math.round(performance.now() - started));
    return {
      detected: true,
      vehicle,
      plate,
      telemetry: {
        platePosition: plate.platePosition,
        speedKmh,
        matchScore: plate.matchScore,
        dimensions: vehicle.dimensions,
        colorConfidence: vehicle.colorConfidence,
        inferencePath: 'external-engine',
      },
      latencyMs,
      inferencePath: 'external-engine',
    };
  }

  // Hybrid 1-Pass Gemini Vision Detection + Targeted Stage-2 ROI Refinement
  private async runGeminiHybrid(
    sample: FrameSample,
    gate: GateRecord,
    traceId: string
  ): Promise<CombinedInferenceResult> {
    const started = performance.now();
    const ai = getGeminiClient();

    const pass1 = await this.withRetryAndBreaker(traceId, gate, async () => {
      const interaction = await withHardTimeout(
        ai.interactions.create({
          model: 'gemini-4-hydrogen',
          store: false,
          generation_config: { thinking_level: 'low' },
          input: [
            {
              type: 'image',
              mime_type: 'image/jpeg',
              data: sample.jpegBuffer.toString('base64'),
            },
            {
              type: 'text',
              text:
                'Inspect this CCTV barrier gate image in a single pass. Detect the primary vehicle approaching or stopped at the barrier gate AND read its license plate if visible. ' +
                'Return normalized 0-1000 coordinates (x, y top-left, w width, h height) for both vehicleBbox and plateBbox in the FULL image. ' +
                'Do NOT invent characters if unreadable; set plateDetected=false when illegible. If no vehicle is clearly in the lane, set vehicleDetected=false.',
            },
          ],
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                vehicleDetected: { type: 'boolean' },
                vehicleType: { type: 'string' },
                vehicleColorHex: { type: 'string' },
                colorConfidence: { type: 'number' },
                vehicleBbox: {
                  type: 'object',
                  properties: {
                    x: { type: 'number' },
                    y: { type: 'number' },
                    w: { type: 'number' },
                    h: { type: 'number' },
                  },
                  required: ['x', 'y', 'w', 'h'],
                },
                dimensions: {
                  type: 'object',
                  properties: {
                    lengthM: { type: 'number' },
                    widthM: { type: 'number' },
                    heightM: { type: 'number' },
                  },
                  required: ['lengthM', 'widthM', 'heightM'],
                },
                plateDetected: { type: 'boolean' },
                plateNumber: { type: 'string' },
                ocrConfidence: { type: 'number' },
                plateBbox: {
                  type: 'object',
                  properties: {
                    x: { type: 'number' },
                    y: { type: 'number' },
                    w: { type: 'number' },
                    h: { type: 'number' },
                  },
                  required: ['x', 'y', 'w', 'h'],
                },
              },
              required: [
                'vehicleDetected',
                'vehicleType',
                'vehicleColorHex',
                'colorConfidence',
                'vehicleBbox',
                'dimensions',
                'plateDetected',
                'plateNumber',
                'ocrConfidence',
                'plateBbox',
              ],
            },
          },
        }),
        20_000,
        'Gemini Vision single-pass ALPR'
      );

      return safeParseJson<{
        vehicleDetected?: boolean;
        vehicleType?: string;
        vehicleColorHex?: string;
        colorConfidence?: number;
        vehicleBbox?: BBox;
        dimensions?: { lengthM: number; widthM: number; heightM: number };
        plateDetected?: boolean;
        plateNumber?: string;
        ocrConfidence?: number;
        plateBbox?: BBox;
      }>(interaction.output_text);
    });

    if (!pass1.vehicleDetected) {
      return {
        detected: false,
        reason: 'No vehicle detected in frame',
        latencyMs: Math.round(performance.now() - started),
        inferencePath: 'gemini-single-pass',
      };
    }

    const vehicleBbox = clampBbox(pass1.vehicleBbox, { x: 220, y: 220, w: 520, h: 520 });
    const colorHex = /^#[0-9A-Fa-f]{6}$/.test(pass1.vehicleColorHex || '')
      ? pass1.vehicleColorHex!.toUpperCase()
      : '#2B2D30';

    let plateStr = sanitizePlateStr(pass1.plateNumber);
    let conf = Math.max(0, Math.min(1, Number((pass1.ocrConfidence ?? 0).toFixed(3))));
    let plateBbox = clampBbox(pass1.plateBbox, {
      x: Math.round(vehicleBbox.x + vehicleBbox.w * 0.35),
      y: Math.round(vehicleBbox.y + vehicleBbox.h * 0.65),
      w: Math.max(24, Math.round(vehicleBbox.w * 0.25)),
      h: Math.max(16, Math.round(vehicleBbox.h * 0.1)),
    });
    let inferencePath = 'gemini-single-pass';

    const forceTwoStage = process.env.INFERENCE_MODE === 'two_stage';
    const needsStage2Refine =
      forceTwoStage ||
      !pass1.plateDetected ||
      plateStr.length < 2 ||
      conf < gate.ocrConfidenceMin;

    let roiBuffer = sample.jpegBuffer;
    let didCropRoi = false;

    if (needsStage2Refine) {
      const roiCrop = await imageProcessor.cropJpeg(gate.id, sample.jpegBuffer, vehicleBbox, {
        minW: 64,
        minH: 48,
        quality: 92,
      });
      roiBuffer = roiCrop.buffer;
      didCropRoi = roiCrop.didCrop;

      if (didCropRoi) {
        inferencePath = 'gemini-hybrid-roi-refined';
        const pass2 = await this.withRetryAndBreaker(traceId, gate, async () => {
          const refine = await withHardTimeout(
            ai.interactions.create({
              model: 'gemini-4-hydrogen',
              store: false,
              generation_config: { thinking_level: 'low' },
              input: [
                {
                  type: 'image',
                  mime_type: 'image/jpeg',
                  data: roiBuffer.toString('base64'),
                },
                {
                  type: 'text',
                  text:
                    'Inspect this cropped vehicle image and read its visible license plate number exactly as printed. ' +
                    'Do NOT guess characters if unreadable; set plateDetected=false if illegible. ' +
                    'Return plateBboxInRoi normalized 0-1000 within this crop, uppercase plateNumber, and ocrConfidence (0.0-1.0).',
                },
              ],
              response_format: {
                type: 'text',
                mime_type: 'application/json',
                schema: {
                  type: 'object',
                  properties: {
                    plateDetected: { type: 'boolean' },
                    plateNumber: { type: 'string' },
                    ocrConfidence: { type: 'number' },
                    plateBboxInRoi: {
                      type: 'object',
                      properties: {
                        x: { type: 'number' },
                        y: { type: 'number' },
                        w: { type: 'number' },
                        h: { type: 'number' },
                      },
                      required: ['x', 'y', 'w', 'h'],
                    },
                  },
                  required: ['plateDetected', 'plateNumber', 'ocrConfidence', 'plateBboxInRoi'],
                },
              },
            }),
            20_000,
            'Gemini Vision Stage-2 ROI OCR'
          );
          return safeParseJson<{
            plateDetected?: boolean;
            plateNumber?: string;
            ocrConfidence?: number;
            plateBboxInRoi?: BBox;
          }>(refine.output_text);
        });

        const refinedPlate = sanitizePlateStr(pass2.plateNumber);
        const refinedConf = Math.max(0, Math.min(1, Number((pass2.ocrConfidence ?? 0).toFixed(3))));
        if (pass2.plateDetected && refinedPlate.length >= 2 && refinedConf >= conf) {
          plateStr = refinedPlate;
          conf = refinedConf;
          const roiBox = clampBbox(pass2.plateBboxInRoi, { x: 380, y: 680, w: 220, h: 90 });
          plateBbox = {
            x: Math.round(vehicleBbox.x + (roiBox.x / 1000) * vehicleBbox.w),
            y: Math.round(vehicleBbox.y + (roiBox.y / 1000) * vehicleBbox.h),
            w: Math.max(16, Math.round((roiBox.w / 1000) * vehicleBbox.w)),
            h: Math.max(12, Math.round((roiBox.h / 1000) * vehicleBbox.h)),
          };
        }
      }
    }

    if (plateStr.length < 2) {
      return {
        detected: false,
        reason: `Vehicle (${(pass1.vehicleType || 'Vehicle').slice(0, 40)}) detected, but no legible license plate found`,
        latencyMs: Math.round(performance.now() - started),
        inferencePath,
      };
    }

    const tracked = plateTracker.recordAndEstimate({
      gateId: gate.id,
      plateNumber: plateStr,
      ocrConfidence: conf,
      vehicleBbox,
    });

    const vehicle: VehicleDetectionResult = {
      vehicleDetected: true,
      vehicleType: (pass1.vehicleType || 'Vehicle').slice(0, 48),
      vehicleColorHex: colorHex,
      vehicleBbox,
      dimensions: {
        lengthM: Number((pass1.dimensions?.lengthM ?? 4.4).toFixed(1)),
        widthM: Number((pass1.dimensions?.widthM ?? 1.8).toFixed(1)),
        heightM: Number((pass1.dimensions?.heightM ?? 1.5).toFixed(1)),
      },
      speedKmh: tracked.speedKmh,
      colorConfidence: Math.max(0, Math.min(100, Math.round(pass1.colorConfidence ?? 95))),
      vehicleRoiJpeg: roiBuffer,
      roiWasCropped: didCropRoi,
    };

    const plate: PlateOcrResult = {
      plateDetected: true,
      plateNumber: tracked.consensusPlate,
      plateBbox,
      ocrConfidence: tracked.consensusConfidence,
      matchScore: Math.round(tracked.consensusConfidence * 100),
      platePosition: {
        x: Number((plateBbox.x / 8).toFixed(1)),
        y: Number(((plateBbox.y - 500) / 50).toFixed(1)),
        z: Number((10 + (1000 - plateBbox.w) / 100).toFixed(1)),
      },
    };

    const latencyMs = Math.max(1, Math.round(performance.now() - started));
    return {
      detected: true,
      vehicle,
      plate,
      telemetry: {
        platePosition: plate.platePosition,
        speedKmh: tracked.speedKmh,
        matchScore: plate.matchScore,
        dimensions: vehicle.dimensions,
        colorConfidence: vehicle.colorConfidence,
        traceId,
        inferencePath,
      },
      latencyMs,
      inferencePath,
    };
  }

  public async inferFrame(
    sample: FrameSample,
    gate: GateRecord,
    traceId: string
  ): Promise<CombinedInferenceResult> {
    await this.semaphore.acquire();
    metricsRegistry.counters.inferenceTotal++;
    try {
      const result = process.env.ALPR_ENGINE_URL?.trim()
        ? await this.withRetryAndBreaker(traceId, gate, () => this.runExternalEngine(sample, gate))
        : await this.runGeminiHybrid(sample, gate, traceId);

      metricsRegistry.recordInferenceLatency(result.latencyMs);
      if (result.detected) {
        metricsRegistry.counters.inferenceDetected++;
      }
      return result;
    } catch (err) {
      metricsRegistry.counters.inferenceErrors++;
      throw err;
    } finally {
      this.semaphore.release();
    }
  }
}

export const inferencePipeline = new DecoupledInferencePipeline();
