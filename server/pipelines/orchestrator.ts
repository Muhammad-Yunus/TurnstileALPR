import crypto from 'crypto';
import { dbRepo } from '../db/repo.ts';
import { rtspPipeline, type FrameSample } from './rtsp.ts';
import { inferencePipeline } from './inference.ts';
import { rustFsPipeline } from './rustfs.ts';
import { decisionPipeline } from './decision.ts';
import { modbusPipeline } from './modbus.ts';
import { imageProcessor } from '../lib/imageProcessor.ts';
import { plateTracker } from '../lib/plateTracker.ts';
import { metricsRegistry } from '../lib/metrics.ts';
import { logger, sanitizeGateForClient } from '../lib/logger.ts';
import type { GateRecord, WsEvent } from '../../shared/types.ts';

type BroadcasterFn = (event: WsEvent) => void;

export class AlprPipelineOrchestrator {
  private broadcast: BroadcasterFn = () => {};
  private telemetryTimer: NodeJS.Timeout | null = null;
  private retentionTimer: NodeJS.Timeout | null = null;
  private inFlightGates = new Set<number>();
  private lastInferenceAt = new Map<number, number>();

  public async initializeStreams(): Promise<void> {
    const gates = await dbRepo.listGates();
    for (const gate of gates) {
      rtspPipeline.startOrUpdateGate(gate);
    }

    rtspPipeline.on('sample', ({ gate, sample }: { gate: GateRecord; sample: FrameSample }) => {
      // Non-blocking backpressure: skip if gate inference is busy or ran < 2.2s ago
      if (this.inFlightGates.has(gate.id)) return;
      const lastRun = this.lastInferenceAt.get(gate.id) ?? 0;
      if (Date.now() - lastRun < 2200) return;

      void this.processAutoSampleWithMotionGate(gate, sample).catch((err) => {
        logger.warn(
          'orchestrator',
          `RTSP sample inference failed: ${err instanceof Error ? err.message : String(err)}`,
          { gateId: gate.id, gateCode: gate.code }
        );
      });
    });

    if (!this.retentionTimer) {
      // Periodic maintenance: prune old system_logs and expired local snapshots every 6 hours
      this.retentionTimer = setInterval(() => {
        const logDays = Number(process.env.LOG_RETENTION_DAYS || 14);
        void dbRepo.pruneOldSystemLogs(logDays).catch(() => 0);
        void rustFsPipeline.pruneExpiredLocalObjects().catch(() => 0);
      }, 6 * 3600 * 1000);
      this.retentionTimer.unref();
    }
  }

  public syncGateStream(gate: GateRecord): void {
    rtspPipeline.startOrUpdateGate(gate);
  }

  public stopGateStream(gateId: number): void {
    rtspPipeline.stopGate(gateId);
  }

  public attachBroadcaster(fn: BroadcasterFn): void {
    this.broadcast = fn;
    logger.attachBroadcaster((logRecord) => {
      this.broadcast({ type: 'system:log', payload: logRecord });
    });

    modbusPipeline.setEventListener((res) => {
      this.broadcast({
        type: 'gate:barrier',
        payload: {
          gateId: res.gateId,
          barrierState: res.barrierState,
          modbusAction: res.command,
          timestamp: res.timestamp,
          acknowledged: res.hardwareAcknowledged,
          error: res.hardwareAcknowledged ? undefined : res.message,
          traceId: res.traceId,
        },
      });
    });

    if (!this.telemetryTimer) {
      this.telemetryTimer = setInterval(() => {
        void this.emitPipelineHealth();
      }, 3000);
      this.telemetryTimer.unref();
    }
  }

  public shutdown(): void {
    if (this.telemetryTimer) {
      clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
    if (this.retentionTimer) {
      clearInterval(this.retentionTimer);
      this.retentionTimer = null;
    }
    rtspPipeline.shutdownAll();
    modbusPipeline.shutdown();
    rustFsPipeline.shutdown();
  }

  private async emitPipelineHealth(): Promise<void> {
    try {
      const gates = await dbRepo.listGates();
      const now = new Date().toISOString();
      for (const gate of gates) {
        const stats = rtspPipeline.getStreamTelemetry(gate);
        this.broadcast({
          type: 'pipeline:tick',
          payload: {
            gateId: gate.id,
            fps: stats.fps,
            queueDepth: stats.queueDepth,
            rtspConnected: stats.rtspConnected,
            rustfsConnected: rustFsPipeline.isS3Connected(),
            motionSkipped: stats.motionSkipped,
            lastError: stats.lastError ?? undefined,
            timestamp: now,
          },
        });
      }
    } catch {
      // Non-fatal telemetry tick
    }
  }

  private async processAutoSampleWithMotionGate(gate: GateRecord, sample: FrameSample) {
    // Layer 1 Pre-Filter: Worker-thread ROI Motion Delta Check
    const motion = await imageProcessor.evaluateMotion(gate.id, sample.jpegBuffer);
    if (!motion.changed) {
      metricsRegistry.counters.framesMotionSkipped++;
      rtspPipeline.recordMotionSkip(gate.id);
      return;
    }
    metricsRegistry.counters.framesMotionPassed++;
    await this.processSampledFrame(gate, sample, { isManual: false });
  }

  public async processGateFrame(gateId: number, overrideRawBuffer?: Buffer) {
    const gate = await dbRepo.getGateById(gateId);
    if (!gate) {
      throw new Error(`Gate ${gateId} not found`);
    }

    // If background inference is currently in-flight for this gate, wait briefly up to 8s
    const waitStart = Date.now();
    while (this.inFlightGates.has(gate.id) && Date.now() - waitStart < 8000) {
      await new Promise((r) => setTimeout(r, 150));
    }

    let sample: FrameSample | undefined;
    if (overrideRawBuffer) {
      const normalizedJpeg = await imageProcessor.normalizeUploadedImageToJpeg(overrideRawBuffer);
      sample = rtspPipeline.pushSample(gate.id, 'manual-frame-upload', normalizedJpeg);
    } else {
      sample = rtspPipeline.getLatestSample(gate.id);
      if (!sample) {
        const streamInfo = rtspPipeline.getStreamTelemetry(gate);
        throw new Error(
          streamInfo.lastError
            ? `No live RTSP frame available (${streamInfo.lastError})`
            : 'No live RTSP frame available in ring buffer. Connect RTSP stream or upload a frame to inspect.'
        );
      }
    }

    return this.processSampledFrame(gate, sample, { isManual: true });
  }

  private async processSampledFrame(
    gate: GateRecord,
    sample: FrameSample,
    options: { isManual: boolean }
  ) {
    const traceId = `trc_${crypto.randomUUID().slice(0, 12)}`;
    if (this.inFlightGates.has(gate.id)) {
      throw new Error(`ALPR inference already running for ${gate.code}`);
    }

    this.inFlightGates.add(gate.id);
    this.lastInferenceAt.set(gate.id, Date.now());

    try {
      // Refresh latest gate state so MANUAL_HOLD / thresholds are always current
      const freshGate = (await dbRepo.getGateById(gate.id)) ?? gate;

      // Stage 2: Hybrid Inference (Worker-Thread ROI Crop + Vision AI + Multi-Frame Tracker)
      const inferred = await inferencePipeline.inferFrame(sample, freshGate, traceId);

      if (!inferred.detected || !inferred.vehicle || !inferred.plate || !inferred.telemetry) {
        return {
          detected: false,
          traceId,
          reason: inferred.reason || 'No vehicle or plate detected',
          latencyMs: inferred.latencyMs,
          gate: sanitizeGateForClient(freshGate),
        };
      }

      const plateNumber = inferred.plate.plateNumber;

      // Plate Cooldown Deduplication for background RTSP samples
      if (!options.isManual && plateTracker.isInCooldown(freshGate.id, plateNumber)) {
        metricsRegistry.counters.cooldownSkipped++;
        logger.info('orchestrator', `Skipped duplicate read for ${plateNumber} within cooldown window`, {
          traceId,
          gateId: freshGate.id,
          gateCode: freshGate.code,
          persist: false,
        });
        return {
          detected: true,
          deduplicated: true,
          traceId,
          reason: `Plate ${plateNumber} deduplicated within cooldown window`,
          latencyMs: inferred.latencyMs,
          telemetry: inferred.telemetry,
          gate: sanitizeGateForClient(freshGate),
        };
      }

      plateTracker.markCooldown(freshGate.id, plateNumber);

      // Prepare deterministic RustFS keys & start non-blocking background upload immediately
      const eventId = crypto.randomUUID();
      const plannedKeys = rustFsPipeline.planSnapshotKeys(freshGate.id, eventId);
      const storageUploadPromise = rustFsPipeline
        .uploadSnapshotPair({
          gateId: freshGate.id,
          eventId,
          fullFrameBuffer: sample.jpegBuffer,
          plateBbox: inferred.plate.plateBbox,
          prePlanned: plannedKeys,
          traceId,
        })
        .catch((err) => {
          logger.error(
            'rustfs',
            `Background snapshot upload failed: ${err instanceof Error ? err.message : String(err)}`,
            { traceId, gateId: freshGate.id, gateCode: freshGate.code }
          );
          return plannedKeys;
        });

      // Stage 4 (Critical Path): Gate Decision & Parking Session Verification
      const decision = await decisionPipeline.evaluatePlate({
        gate: freshGate,
        plateNumber,
        ocrConfidence: inferred.plate.ocrConfidence,
        fullFrameKey: plannedKeys.fullFrameUrl,
      });

      // Stage 5 (Critical Path): Hardware Barrier Control — Respects MANUAL_HOLD Lockout!
      let nextBarrierState = freshGate.barrierState;
      let effectiveModbusAction = decision.modbusAction;

      if (freshGate.barrierState === 'MANUAL_HOLD') {
        effectiveModbusAction = 'NONE';
        logger.warn(
          'orchestrator',
          `Gate ${freshGate.code} is in MANUAL_HOLD lockout; suppressed auto-decision (${decision.decisionStatus}) for ${plateNumber}`,
          { traceId, gateId: freshGate.id, gateCode: freshGate.code }
        );
      } else if (decision.shouldAutoOpen && freshGate.status === 'ONLINE') {
        nextBarrierState = 'AUTO_OPEN';
        void modbusPipeline.enqueueCommand(
          freshGate.id,
          'OPEN_BARRIER',
          freshGate.barrierHoldDelay,
          traceId
        );
      } else if (decision.decisionStatus === 'DENIED') {
        nextBarrierState = 'CLOSED';
        void modbusPipeline.enqueueCommand(freshGate.id, 'CLOSE_BARRIER', undefined, traceId);
      }

      // Persist detection log & daily rollover read counter (without waiting on S3 network IO)
      const [log, updatedGate] = await Promise.all([
        dbRepo.createDetectionLog({
          gateId: freshGate.id,
          sessionId: decision.session?.id ?? null,
          plateNumber,
          ocrConfidence: inferred.plate.ocrConfidence,
          vehicleType: inferred.vehicle.vehicleType,
          vehicleColorHex: inferred.vehicle.vehicleColorHex,
          vehicleBboxJson: JSON.stringify(inferred.vehicle.vehicleBbox),
          plateBboxJson: JSON.stringify(inferred.plate.plateBbox),
          fullFrameKey: plannedKeys.fullFrameUrl,
          plateCropKey: plannedKeys.plateCropUrl,
          decisionStatus: decision.decisionStatus,
          modbusAction: effectiveModbusAction,
          latencyMs: inferred.latencyMs,
          detectedAt: sample.capturedAt,
          telemetryJson: JSON.stringify(inferred.telemetry),
        }),
        dbRepo.recordGateDetectionRead(freshGate.id, {
          lastOcrConfidence: inferred.plate.ocrConfidence,
          lastPlate: plateNumber,
          lastVehicleType: inferred.vehicle.vehicleType,
          lastReadAt: sample.capturedAt,
          thumbnailUrl: plannedKeys.fullFrameUrl,
        }),
      ]);

      // Keep upload promise tracked in background (logs if any failure)
      void storageUploadPromise;

      const safeUpdatedGate = updatedGate ? sanitizeGateForClient(updatedGate) : sanitizeGateForClient(freshGate);

      this.broadcast({
        type: 'detection:new',
        payload: {
          gateId: freshGate.id,
          gateCode: freshGate.code,
          traceId,
          log,
          session: decision.session,
          vehicleBbox: inferred.vehicle.vehicleBbox,
          plateBbox: inferred.plate.plateBbox,
          telemetry: inferred.telemetry,
          barrierState: nextBarrierState,
        },
      });

      this.broadcast({
        type: 'gate:updated',
        payload: safeUpdatedGate,
      });

      logger.info(
        'orchestrator',
        `ALPR ${plateNumber} (${(inferred.plate.ocrConfidence * 100).toFixed(1)}%) -> ${decision.decisionStatus} [${effectiveModbusAction}]`,
        {
          traceId,
          gateId: freshGate.id,
          gateCode: freshGate.code,
          context: {
            latencyMs: inferred.latencyMs,
            path: inferred.inferencePath,
            speedKmh: inferred.telemetry.speedKmh,
          },
          persist: decision.decisionStatus === 'DENIED',
        }
      );

      return {
        detected: true,
        traceId,
        log,
        session: decision.session,
        decision,
        telemetry: inferred.telemetry,
        gate: safeUpdatedGate,
      };
    } catch (err) {
      logger.error(
        'orchestrator',
        `ALPR pipeline error: ${err instanceof Error ? err.message : String(err)}`,
        { traceId, gateId: gate.id, gateCode: gate.code }
      );
      throw err;
    } finally {
      this.inFlightGates.delete(gate.id);
    }
  }
}

export const pipelineOrchestrator = new AlprPipelineOrchestrator();
