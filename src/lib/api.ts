import type {
  AccessStatus,
  DetectionLogRecord,
  DirectorySummaryStats,
  GateRecord,
  ParkingSessionRecord,
  PipelineMetricsSnapshot,
  RegisteredVehicleRecord,
  SystemLogRecord,
  VehicleTelemetry,
} from '../../shared/types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export interface HealthInfo {
  status: string;
  dialect: 'postgres' | 'sqlite';
  dbProbe?: { ok: boolean; latencyMs: number; error?: string };
  dbConnection: {
    requestedDialect: string;
    activeDialect: 'postgres' | 'sqlite';
    host?: string;
    port?: number;
    database?: string;
    pgError?: string;
  };
  rustfsBucket: string;
  rustfsS3Connected: boolean;
  webrtcSignalingUrl: string;
  alprMode: 'external-engine' | 'gemini-vision' | 'unconfigured';
  circuitBreakerState?: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
  activeStreams?: number;
  uptimeSec: number;
}

export interface GateWithStream extends GateRecord {
  streamTelemetry?: {
    gateId: number;
    fps: number;
    queueDepth: number;
    rtspConnected: boolean;
    lastError: string | null;
    lastSampleAt: string | null;
    webrtcSignalingUrl: string;
  };
}

export const api = {
  getHealth: () => requestJson<HealthInfo>('/api/health'),
  getMetrics: () => requestJson<PipelineMetricsSnapshot>('/api/metrics'),
  listSystemLogs: (params?: {
    traceId?: string;
    gateId?: number;
    level?: string;
    component?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.traceId) qs.set('traceId', params.traceId);
    if (params?.gateId) qs.set('gateId', String(params.gateId));
    if (params?.level && params.level !== 'ALL') qs.set('level', params.level);
    if (params?.component && params.component !== 'ALL') qs.set('component', params.component);
    if (params?.limit) qs.set('limit', String(params.limit));
    return requestJson<SystemLogRecord[]>(`/api/logs?${qs.toString()}`);
  },
  getSummaryStats: () => requestJson<DirectorySummaryStats>('/api/stats/summary'),
  listGates: () => requestJson<GateWithStream[]>('/api/gates'),
  getGate: (id: number) =>
    requestJson<{
      gate: GateRecord;
      streamTelemetry: {
        gateId: number;
        fps: number;
        queueDepth: number;
        rtspConnected: boolean;
        lastError: string | null;
        lastSampleAt: string | null;
        webrtcSignalingUrl: string;
      };
    }>(`/api/gates/${id}`),
  createGate: (payload: Record<string, unknown>) =>
    requestJson<GateRecord>('/api/gates', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateGate: (id: number, payload: Partial<GateRecord>) =>
    requestJson<GateRecord>(`/api/gates/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteGate: (id: number) =>
    requestJson<{ deleted: boolean }>(`/api/gates/${id}`, { method: 'DELETE' }),
  testModbusPreview: (payload: {
    modbusHost: string;
    modbusPort: number;
    modbusUnitId: number;
    sensorRegister: number;
  }) =>
    requestJson<{ reachable: boolean; latencyMs: number; message: string }>(
      '/api/gates/modbus/test-preview',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  testGateModbus: (id: number) =>
    requestJson<{ reachable: boolean; latencyMs: number; message: string }>(
      `/api/gates/${id}/modbus/test`,
      { method: 'POST' }
    ),
  sendBarrierCommand: (id: number, action: 'OPEN_BARRIER' | 'CLOSE_BARRIER' | 'MANUAL_HOLD') =>
    requestJson<{
      result: { message: string; barrierState: string; hardwareAcknowledged: boolean };
      gate: GateRecord;
    }>(`/api/gates/${id}/barrier`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  triggerAlpr: (id: number, imageBase64?: string) =>
    requestJson<{
      detected: boolean;
      reason?: string;
      latencyMs?: number;
      log?: DetectionLogRecord;
      session?: ParkingSessionRecord | null;
      telemetry?: VehicleTelemetry;
      gate: GateRecord;
    }>(`/api/gates/${id}/trigger-alpr`, {
      method: 'POST',
      body: JSON.stringify(imageBase64 ? { imageBase64 } : {}),
    }),
  captureSnapshot: (id: number) =>
    requestJson<{ capturedAt: string; fullFrameKey: string; plateCropKey: string }>(
      `/api/gates/${id}/snapshot`,
      { method: 'POST' }
    ),
  negotiateWebRtc: (id: number, sdp?: string) =>
    requestJson<{
      mode: 'whep' | 'mjpeg_fallback';
      sdpAnswer?: string;
      gateId?: number;
      mjpegUrl?: string;
      rtspConnected?: boolean;
      lastError?: string | null;
      fps?: number;
    }>(`/api/streams/${id}/webrtc`, {
      method: 'POST',
      body: JSON.stringify({ sdp }),
    }),
  listDetections: (params?: { gateId?: number; plate?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.gateId) qs.set('gateId', String(params.gateId));
    if (params?.plate) qs.set('plate', params.plate);
    if (params?.limit) qs.set('limit', String(params.limit));
    return requestJson<DetectionLogRecord[]>(`/api/detections?${qs.toString()}`);
  },
  listVehicles: (search?: string) => {
    const qs = search ? `?search=${encodeURIComponent(search)}` : '';
    return requestJson<RegisteredVehicleRecord[]>(`/api/vehicles${qs}`);
  },
  createVehicle: (payload: {
    plateNumber: string;
    ownerName: string;
    vehicleType: string;
    vehicleColorHex: string;
    accessStatus: AccessStatus;
    notes: string;
  }) =>
    requestJson<RegisteredVehicleRecord>('/api/vehicles', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateVehicle: (id: number, payload: Partial<RegisteredVehicleRecord>) =>
    requestJson<RegisteredVehicleRecord>(`/api/vehicles/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteVehicle: (id: number) =>
    requestJson<{ deleted: boolean }>(`/api/vehicles/${id}`, { method: 'DELETE' }),
  listSessions: (status?: string) => {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    return requestJson<ParkingSessionRecord[]>(`/api/sessions${qs}`);
  },
  closeSession: (id: number) =>
    requestJson<ParkingSessionRecord>(`/api/sessions/${id}/close`, { method: 'PATCH' }),
};
