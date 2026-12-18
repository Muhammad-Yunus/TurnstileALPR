import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'crypto';
import { checkDbHealth, getDbSync } from '../db/index.ts';
import { dbRepo } from '../db/repo.ts';
import { rtspPipeline } from '../pipelines/rtsp.ts';
import { rustFsPipeline } from '../pipelines/rustfs.ts';
import { modbusPipeline, type ModbusCommandType } from '../pipelines/modbus.ts';
import { pipelineOrchestrator } from '../pipelines/orchestrator.ts';
import { wsBroadcaster } from '../ws/broadcaster.ts';
import { logger, mergeRedactedRtspUrl, sanitizeGateForClient } from '../lib/logger.ts';
import { metricsRegistry } from '../lib/metrics.ts';
import type {
  BarrierState,
  GateStatus,
  LaneDirection,
  AccessStatus,
} from '../../shared/types.ts';

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
): express.RequestHandler {
  return (req, res, next) => {
    void fn(req, res, next).catch(next);
  };
}

function parsePositiveId(raw: unknown): number | null {
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function isValidUrlScheme(urlStr: string, allowedProtocols: string[]): boolean {
  if (urlStr.startsWith('/')) return !urlStr.startsWith('//');
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    // Block cloud instance metadata SSRF targets while allowing local LAN CCTV / MediaMTX hosts
    if (host === '169.254.169.254' || host === 'metadata.google.internal' || host === 'metadata') {
      return false;
    }
    return allowedProtocols.includes(parsed.protocol);
  } catch {
    return false;
  }
}

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function sanitizePlate(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 16);
}

export function createApiRouter(): express.Router {
  const router = express.Router();

  router.get(
    '/health',
    asyncHandler(async (_req, res) => {
      const ctx = getDbSync();
      const dbProbe = await checkDbHealth();
      const hasGemini = Boolean(
        process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
      );
      const alprMode = process.env.ALPR_ENGINE_URL?.trim()
        ? 'external-engine'
        : hasGemini
          ? 'gemini-vision'
          : 'unconfigured';

      const metrics = metricsRegistry.snapshot();
      const overallStatus = dbProbe.ok ? 'ok' : 'degraded';

      res.status(dbProbe.ok ? 200 : 503).json({
        status: overallStatus,
        dialect: ctx.dialect,
        dbProbe,
        dbConnection: ctx.connectionInfo,
        rustfsBucket: rustFsPipeline.getBucketName(),
        rustfsS3Connected: rustFsPipeline.isS3Connected(),
        webrtcSignalingUrl: process.env.WEBRTC_SIGNALING_URL || '',
        alprMode,
        circuitBreakerState: metrics.circuitBreakerState,
        activeStreams: metrics.activeStreams,
        uptimeSec: metrics.uptimeSec,
      });
    })
  );

  router.get(
    '/metrics',
    asyncHandler(async (_req, res) => {
      res.json(metricsRegistry.snapshot());
    })
  );

  router.get(
    '/logs',
    asyncHandler(async (req, res) => {
      const traceId = typeof req.query.traceId === 'string' ? req.query.traceId : undefined;
      const gateId = req.query.gateId ? parsePositiveId(req.query.gateId) ?? undefined : undefined;
      const level = typeof req.query.level === 'string' ? req.query.level : undefined;
      const component = typeof req.query.component === 'string' ? req.query.component : undefined;
      const limit = Math.min(300, Math.max(1, Number(req.query.limit) || 100));

      const logs = await dbRepo.listSystemLogs({ traceId, gateId, level, component, limit });
      res.json(logs);
    })
  );

  router.get(
    '/stats/summary',
    asyncHandler(async (_req, res) => {
      const summary = await dbRepo.getSummaryStats();
      res.json(summary);
    })
  );

  // Gates CRUD & Control
  router.get(
    '/gates',
    asyncHandler(async (_req, res) => {
      const gates = await dbRepo.listGates();
      const enriched = gates.map((g) => ({
        ...sanitizeGateForClient(g),
        streamTelemetry: rtspPipeline.getStreamTelemetry(g),
      }));
      res.json(enriched);
    })
  );

  router.get(
    '/gates/:id',
    asyncHandler(async (req, res) => {
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid gate ID' });
        return;
      }
      const gate = await dbRepo.getGateById(id);
      if (!gate) {
        res.status(404).json({ error: 'Gate not found' });
        return;
      }
      const streamTelemetry = rtspPipeline.getStreamTelemetry(gate);
      res.json({ gate: sanitizeGateForClient(gate), streamTelemetry });
    })
  );

  router.post(
    '/gates',
    asyncHandler(async (req, res) => {
      const body = req.body as Record<string, unknown>;
      const code = String(body.code || '').trim().toUpperCase();
      const name = String(body.name || '').trim().toUpperCase();
      const rtspUrl = String(body.rtspUrl || '').trim();
      const webrtcUrl = String(body.webrtcUrl || '').trim();

      if (!code || !name) {
        res.status(400).json({ error: 'Gate code and name are required' });
        return;
      }
      if (!isValidUrlScheme(rtspUrl, ['rtsp:', 'rtsps:', 'http:', 'https:'])) {
        res.status(400).json({
          error: 'Invalid RTSP URL scheme (expected rtsp://, rtsps://, http://, or https://)',
        });
        return;
      }
      if (webrtcUrl && !isValidUrlScheme(webrtcUrl, ['http:', 'https:', 'ws:', 'wss:'])) {
        res.status(400).json({ error: 'Invalid WebRTC endpoint scheme' });
        return;
      }

      const laneDirection: LaneDirection =
        body.laneDirection === 'OUT' || body.laneDirection === 'BI-DIR'
          ? body.laneDirection
          : 'IN';
      const status: GateStatus =
        body.status === 'MAINTENANCE' || body.status === 'OFFLINE' ? body.status : 'ONLINE';
      const barrierState: BarrierState =
        body.barrierState === 'OPEN' || body.barrierState === 'MANUAL_HOLD'
          ? body.barrierState
          : 'CLOSED';

      try {
        const created = await dbRepo.createGate({
          code,
          name,
          laneDirection,
          rtspUrl,
          webrtcUrl,
          thumbnailUrl: '',
          status,
          barrierState,
          modbusHost: String(body.modbusHost || '127.0.0.1').trim().slice(0, 128),
          modbusPort: Math.round(clampNumber(body.modbusPort, 1, 65535, 502)),
          modbusUnitId: Math.round(clampNumber(body.modbusUnitId, 0, 255, 1)),
          openCoil: Math.round(clampNumber(body.openCoil, 0, 65535, 0)),
          closeCoil: Math.round(clampNumber(body.closeCoil, 0, 65535, 1)),
          sensorRegister: Math.round(clampNumber(body.sensorRegister, 0, 65535, 100)),
          barrierHoldDelay: clampNumber(body.barrierHoldDelay, 1, 60, 5.0),
          ocrConfidenceMin: clampNumber(body.ocrConfidenceMin, 0.1, 1.0, 0.85),
          autoOpenThreshold: clampNumber(body.autoOpenThreshold, 0.1, 1.0, 0.9),
        });

        pipelineOrchestrator.syncGateStream(created);
        const safeCreated = sanitizeGateForClient(created);
        wsBroadcaster.broadcast({ type: 'gate:updated', payload: safeCreated });
        logger.audit('api', `Created gate ${created.code} (${created.name})`, {
          gateId: created.id,
          gateCode: created.code,
          context: { laneDirection, status, modbusHost: created.modbusHost },
        });
        res.status(201).json(safeCreated);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create gate' });
      }
    })
  );

  router.patch(
    '/gates/:id',
    asyncHandler(async (req, res) => {
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid gate ID' });
        return;
      }

      const existing = await dbRepo.getGateById(id);
      if (!existing) {
        res.status(404).json({ error: 'Gate not found' });
        return;
      }

      const body = req.body as Record<string, unknown>;
      const patch: Record<string, unknown> = {};

      if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim().toUpperCase();
      if (typeof body.code === 'string' && body.code.trim()) patch.code = body.code.trim().toUpperCase();
      if (body.laneDirection === 'IN' || body.laneDirection === 'OUT' || body.laneDirection === 'BI-DIR') {
        patch.laneDirection = body.laneDirection;
      }
      if (typeof body.rtspUrl === 'string') {
        const mergedRtsp = mergeRedactedRtspUrl(body.rtspUrl, existing.rtspUrl);
        if (!isValidUrlScheme(mergedRtsp, ['rtsp:', 'rtsps:', 'http:', 'https:'])) {
          res.status(400).json({ error: 'Invalid RTSP URL' });
          return;
        }
        patch.rtspUrl = mergedRtsp;
      }
      if (typeof body.webrtcUrl === 'string') {
        if (body.webrtcUrl && !isValidUrlScheme(body.webrtcUrl, ['http:', 'https:', 'ws:', 'wss:'])) {
          res.status(400).json({ error: 'Invalid WebRTC URL' });
          return;
        }
        patch.webrtcUrl = body.webrtcUrl.trim();
      }
      if (body.status === 'ONLINE' || body.status === 'MAINTENANCE' || body.status === 'OFFLINE') {
        patch.status = body.status;
      }
      if (typeof body.modbusHost === 'string' && body.modbusHost.trim()) {
        patch.modbusHost = body.modbusHost.trim().slice(0, 128);
      }
      if (body.modbusPort !== undefined) patch.modbusPort = Math.round(clampNumber(body.modbusPort, 1, 65535, existing.modbusPort));
      if (body.modbusUnitId !== undefined) patch.modbusUnitId = Math.round(clampNumber(body.modbusUnitId, 0, 255, existing.modbusUnitId));
      if (body.openCoil !== undefined) patch.openCoil = Math.round(clampNumber(body.openCoil, 0, 65535, existing.openCoil));
      if (body.closeCoil !== undefined) patch.closeCoil = Math.round(clampNumber(body.closeCoil, 0, 65535, existing.closeCoil));
      if (body.sensorRegister !== undefined) patch.sensorRegister = Math.round(clampNumber(body.sensorRegister, 0, 65535, existing.sensorRegister));
      if (body.barrierHoldDelay !== undefined) patch.barrierHoldDelay = clampNumber(body.barrierHoldDelay, 1, 60, existing.barrierHoldDelay);
      if (body.ocrConfidenceMin !== undefined) patch.ocrConfidenceMin = clampNumber(body.ocrConfidenceMin, 0.1, 1.0, existing.ocrConfidenceMin);
      if (body.autoOpenThreshold !== undefined) patch.autoOpenThreshold = clampNumber(body.autoOpenThreshold, 0.1, 1.0, existing.autoOpenThreshold);

      const updated = await dbRepo.updateGate(id, patch);
      if (updated) {
        pipelineOrchestrator.syncGateStream(updated);
        const safeUpdated = sanitizeGateForClient(updated);
        wsBroadcaster.broadcast({ type: 'gate:updated', payload: safeUpdated });
        res.json(safeUpdated);
        return;
      }
      res.status(404).json({ error: 'Gate not found' });
    })
  );

  router.delete(
    '/gates/:id',
    asyncHandler(async (req, res) => {
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid gate ID' });
        return;
      }
      const existing = await dbRepo.getGateById(id);
      pipelineOrchestrator.stopGateStream(id);
      const deleted = await dbRepo.deleteGate(id);
      if (!deleted) {
        res.status(404).json({ error: 'Gate not found' });
        return;
      }
      logger.audit('api', `Deleted gate #${id} (${existing?.code ?? 'unknown'})`, {
        gateId: null,
        gateCode: existing?.code ?? null,
      });
      res.json({ deleted: true });
    })
  );

  router.post(
    '/gates/modbus/test-preview',
    asyncHandler(async (req, res) => {
      const body = req.body as Record<string, unknown>;
      const result = await modbusPipeline.testConnection({
        modbusHost: String(body.modbusHost || '127.0.0.1').trim().slice(0, 128),
        modbusPort: Math.round(clampNumber(body.modbusPort, 1, 65535, 502)),
        modbusUnitId: Math.round(clampNumber(body.modbusUnitId, 0, 255, 1)),
        sensorRegister: Math.round(clampNumber(body.sensorRegister, 0, 65535, 100)),
      });
      res.json(result);
    })
  );

  router.post(
    '/gates/:id/modbus/test',
    asyncHandler(async (req, res) => {
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid gate ID' });
        return;
      }
      const gate = await dbRepo.getGateById(id);
      if (!gate) {
        res.status(404).json({ error: 'Gate not found' });
        return;
      }
      const result = await modbusPipeline.testConnection(gate);
      res.json(result);
    })
  );

  router.post(
    '/gates/:id/barrier',
    asyncHandler(async (req, res) => {
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid gate ID' });
        return;
      }
      const gate = await dbRepo.getGateById(id);
      if (!gate) {
        res.status(404).json({ error: 'Gate not found' });
        return;
      }
      const body = req.body as { action?: string; reason?: string };
      const action: ModbusCommandType =
        body.action === 'OPEN_BARRIER' || body.action === 'MANUAL_HOLD'
          ? body.action
          : 'CLOSE_BARRIER';
      const traceId = `man_${crypto.randomUUID().slice(0, 10)}`;

      const result = await modbusPipeline.enqueueCommand(
        gate.id,
        action,
        action === 'OPEN_BARRIER' ? gate.barrierHoldDelay : undefined,
        traceId
      );
      logger.audit('modbus', `Manual operator barrier command: ${action} -> ${result.barrierState}`, {
        traceId,
        gateId: gate.id,
        gateCode: gate.code,
        context: { ack: result.hardwareAcknowledged, reason: body.reason || 'operator-dock' },
      });

      const updatedGate = await dbRepo.getGateById(gate.id);
      const safeGate = updatedGate ? sanitizeGateForClient(updatedGate) : null;
      if (safeGate) {
        wsBroadcaster.broadcast({ type: 'gate:updated', payload: safeGate });
      }
      res.json({ result, gate: safeGate });
    })
  );

  // Trigger real ALPR inference on current RTSP ring buffer frame OR uploaded base64 image frame
  router.post(
    '/gates/:id/trigger-alpr',
    asyncHandler(async (req, res) => {
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid gate ID' });
        return;
      }
      try {
        const body = (req.body || {}) as { imageBase64?: string };
        let overrideBuffer: Buffer | undefined;
        if (typeof body.imageBase64 === 'string' && body.imageBase64.length > 0) {
          const cleaned = body.imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
          overrideBuffer = Buffer.from(cleaned, 'base64');
        }
        const outcome = await pipelineOrchestrator.processGateFrame(id, overrideBuffer);
        res.json(outcome);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'ALPR inference failed';
        logger.warn('alpr', `Manual trigger-alpr failed on gate #${id}: ${msg}`, {
          gateId: id,
          context: { error: msg },
        });
        res.status(422).json({ error: msg });
      }
    })
  );

  router.post(
    '/gates/:id/snapshot',
    asyncHandler(async (req, res) => {
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid gate ID' });
        return;
      }
      const gate = await dbRepo.getGateById(id);
      if (!gate) {
        res.status(404).json({ error: 'Gate not found' });
        return;
      }
      const frameBuffer = rtspPipeline.getLatestLiveFrame(gate.id);
      if (!frameBuffer) {
        res.status(409).json({ error: 'No live RTSP frame buffered to snapshot' });
        return;
      }
      const eventId = `snap_${crypto.randomUUID()}`;
      const keys = await rustFsPipeline.uploadSnapshotPair({
        gateId: gate.id,
        eventId,
        fullFrameBuffer: frameBuffer,
        plateBbox: { x: 400, y: 500, w: 200, h: 100 },
      });
      res.json({ capturedAt: new Date().toISOString(), ...keys });
    })
  );

  // Single latest JPEG snapshot from FFmpeg RTSP Branch A (avoids HTTP/1.1 MJPEG socket exhaustion)
  router.get(
    '/streams/:id/latest.jpg',
    asyncHandler(async (req, res) => {
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid gate ID' });
        return;
      }
      const gate = await dbRepo.getGateById(id);
      if (!gate) {
        res.status(404).json({ error: 'Gate not found' });
        return;
      }
      const latest = rtspPipeline.getLatestLiveFrame(id);
      if (!latest) {
        res.status(404).json({ error: 'No live RTSP frame buffered yet' });
        return;
      }
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.send(latest);
    })
  );

  // Real MJPEG stream directly from FFmpeg RTSP Branch A with backpressure protection
  router.get(
    '/streams/:id/mjpeg',
    asyncHandler(async (req, res) => {
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid gate ID' });
        return;
      }
      const gate = await dbRepo.getGateById(id);
      if (!gate) {
        res.status(404).json({ error: 'Gate not found' });
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        Connection: 'keep-alive',
      });
      res.flushHeaders();

      let cleaned = false;
      let drainSkips = 0;
      let unsubscribe = () => {};

      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        unsubscribe();
        req.off('close', cleanup);
        res.off('close', cleanup);
        res.off('error', cleanup);
      };

      const writeFrame = (jpeg: Buffer) => {
        if (cleaned || res.writableEnded || res.destroyed) {
          cleanup();
          return;
        }
        if (res.writableNeedDrain) {
          drainSkips += 1;
          if (drainSkips > 30) {
            cleanup();
            try {
              res.end();
            } catch {
              // Ignore closed socket
            }
          }
          return;
        }
        drainSkips = 0;
        try {
          res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`);
          res.write(jpeg);
          res.write('\r\n');
        } catch {
          cleanup();
        }
      };

      unsubscribe = rtspPipeline.subscribeLiveFrames(id, writeFrame);
      req.on('close', cleanup);
      res.on('close', cleanup);
      res.on('error', cleanup);

      const latest = rtspPipeline.getLatestLiveFrame(id);
      if (latest) {
        writeFrame(latest);
      }
    })
  );

  // Real WebRTC WHEP Signaling Bridge (MediaMTX / go2rtc)
  router.post(
    '/streams/:id/webrtc',
    asyncHandler(async (req, res) => {
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid gate ID' });
        return;
      }
      const gate = await dbRepo.getGateById(id);
      if (!gate) {
        res.status(404).json({ error: 'Gate not found' });
        return;
      }

      const targetUrl = gate.webrtcUrl?.trim() || process.env.WEBRTC_SIGNALING_URL?.trim();
      const sdpOffer = typeof req.body === 'string' ? req.body : (req.body as { sdp?: string })?.sdp;

      if (targetUrl && sdpOffer && isValidUrlScheme(targetUrl, ['http:', 'https:'])) {
        try {
          const whepEndpoint = targetUrl.includes('/whep')
            ? targetUrl
            : new URL(`/gate-${gate.id}/whep`, targetUrl).toString();
          const upstream = await fetch(whepEndpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/sdp' },
            body: sdpOffer,
            signal: AbortSignal.timeout(3000),
          });
          if (upstream.ok) {
            const answerSdp = await upstream.text();
            res.json({ mode: 'whep', sdpAnswer: answerSdp });
            return;
          }
        } catch {
          // Fall through to FFmpeg MJPEG live stream status
        }
      }

      const telemetry = rtspPipeline.getStreamTelemetry(gate);
      res.json({
        mode: 'mjpeg_fallback',
        gateId: gate.id,
        mjpegUrl: `/api/streams/${gate.id}/mjpeg`,
        rtspConnected: telemetry.rtspConnected,
        lastError: telemetry.lastError,
        fps: telemetry.fps,
      });
    })
  );

  // Detection Logs
  router.get(
    '/detections',
    asyncHandler(async (req, res) => {
      const gateId = req.query.gateId ? parsePositiveId(req.query.gateId) ?? undefined : undefined;
      const plate = typeof req.query.plate === 'string' ? req.query.plate : undefined;
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
      const logs = await dbRepo.listDetectionLogs({ gateId, plate, limit });
      res.json(logs);
    })
  );

  // Registered Vehicles CRUD
  router.get(
    '/vehicles',
    asyncHandler(async (req, res) => {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const rows = await dbRepo.listVehicles(search);
      res.json(rows);
    })
  );

  router.post(
    '/vehicles',
    asyncHandler(async (req, res) => {
      const body = req.body as Record<string, unknown>;
      const plateNumber = sanitizePlate(body.plateNumber);
      if (plateNumber.length < 2) {
        res.status(400).json({ error: 'Valid plate number is required (2-16 chars)' });
        return;
      }
      const accessStatus: AccessStatus =
        body.accessStatus === 'GRANTED' ||
        body.accessStatus === 'VISITOR' ||
        body.accessStatus === 'DENIED'
          ? body.accessStatus
          : 'REGISTERED';

      try {
        const created = await dbRepo.createVehicle({
          plateNumber,
          ownerName: String(body.ownerName || 'Registered Driver').trim().slice(0, 80),
          vehicleType: String(body.vehicleType || 'Sedan').trim().slice(0, 48),
          vehicleColorHex:
            typeof body.vehicleColorHex === 'string' && /^#[0-9A-Fa-f]{6}$/.test(body.vehicleColorHex)
              ? body.vehicleColorHex
              : '#2B2D30',
          accessStatus,
          notes: String(body.notes || '').trim().slice(0, 200),
          validUntil: typeof body.validUntil === 'string' && body.validUntil ? body.validUntil : null,
        });
        logger.audit('registry', `Registered plate ${created.plateNumber} as ${created.accessStatus}`);
        res.status(201).json(created);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to register vehicle' });
      }
    })
  );

  router.patch(
    '/vehicles/:id',
    asyncHandler(async (req, res) => {
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid vehicle ID' });
        return;
      }
      const body = req.body as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      if (body.plateNumber !== undefined) {
        const plate = sanitizePlate(body.plateNumber);
        if (plate.length < 2) {
          res.status(400).json({ error: 'Invalid plate number' });
          return;
        }
        patch.plateNumber = plate;
      }
      if (typeof body.ownerName === 'string') patch.ownerName = body.ownerName.trim().slice(0, 80);
      if (typeof body.vehicleType === 'string') patch.vehicleType = body.vehicleType.trim().slice(0, 48);
      if (typeof body.vehicleColorHex === 'string' && /^#[0-9A-Fa-f]{6}$/.test(body.vehicleColorHex)) {
        patch.vehicleColorHex = body.vehicleColorHex;
      }
      if (
        body.accessStatus === 'GRANTED' ||
        body.accessStatus === 'REGISTERED' ||
        body.accessStatus === 'VISITOR' ||
        body.accessStatus === 'DENIED'
      ) {
        patch.accessStatus = body.accessStatus;
      }
      if (typeof body.notes === 'string') patch.notes = body.notes.trim().slice(0, 200);
      if (body.validUntil !== undefined) {
        patch.validUntil =
          typeof body.validUntil === 'string' && body.validUntil.trim()
            ? body.validUntil.trim()
            : null;
      }

      const updated = await dbRepo.updateVehicle(id, patch);
      if (!updated) {
        res.status(404).json({ error: 'Vehicle not found' });
        return;
      }
      res.json(updated);
    })
  );

  router.delete(
    '/vehicles/:id',
    asyncHandler(async (req, res) => {
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid vehicle ID' });
        return;
      }
      const deleted = await dbRepo.deleteVehicle(id);
      if (!deleted) {
        res.status(404).json({ error: 'Vehicle not found' });
        return;
      }
      logger.audit('registry', `Removed vehicle #${id} from registry`);
      res.json({ deleted: true });
    })
  );

  // Parking Sessions
  router.get(
    '/sessions',
    asyncHandler(async (req, res) => {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const rows = await dbRepo.listParkingSessions(status, 100);
      res.json(rows);
    })
  );

  router.patch(
    '/sessions/:id/close',
    asyncHandler(async (req, res) => {
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid session ID' });
        return;
      }
      const target = await dbRepo.getParkingSessionById(id);
      if (!target) {
        res.status(404).json({ error: 'Session not found' });
        return;
      }
      const exitTime = new Date();
      const durationSeconds = Math.max(
        1,
        Math.round((exitTime.getTime() - new Date(target.entryTime).getTime()) / 1000)
      );
      const updated = await dbRepo.updateParkingSession(id, {
        status: 'EXITED',
        exitTime: exitTime.toISOString(),
        durationSeconds,
      });
      logger.audit('sessions', `Force-closed parking session #${id} (${target.plateNumber})`);
      res.json(updated);
    })
  );

  // RustFS Object Storage Proxy
  router.get(
    '/storage/object',
    asyncHandler(async (req, res) => {
      const key = typeof req.query.key === 'string' ? req.query.key : '';
      if (!key) {
        res.status(400).json({ error: 'Missing object key' });
        return;
      }
      const obj = await rustFsPipeline.getObject(key);
      if (!obj) {
        res.status(404).json({ error: 'Snapshot object not found' });
        return;
      }
      res.setHeader('Content-Type', obj.contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(obj.body);
    })
  );

  return router;
}
