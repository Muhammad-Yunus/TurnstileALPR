export type LaneDirection = 'IN' | 'OUT' | 'BI-DIR';
export type GateStatus = 'ONLINE' | 'MAINTENANCE' | 'OFFLINE';
export type BarrierState = 'CLOSED' | 'OPEN' | 'AUTO_CLOSED' | 'AUTO_OPEN' | 'MANUAL_HOLD';
export type AccessStatus = 'GRANTED' | 'REGISTERED' | 'VISITOR' | 'DENIED';
export type ParkingSessionStatus = 'IN_PARK' | 'EXITED' | 'INVALID_EXIT' | 'DENIED';

export interface BBox {
  x: number; // normalized 0..1000
  y: number; // normalized 0..1000
  w: number; // normalized 0..1000
  h: number; // normalized 0..1000
}

export interface VehicleTelemetry {
  platePosition: { x: number; y: number; z: number };
  speedKmh: number;
  matchScore: number;
  dimensions: { lengthM: number; widthM: number; heightM: number };
  colorConfidence: number;
  traceId?: string;
  inferencePath?: string;
}

export interface GateRecord {
  id: number;
  name: string;
  code: string;
  laneDirection: LaneDirection;
  rtspUrl: string;
  webrtcUrl: string;
  thumbnailUrl: string;
  status: GateStatus;
  barrierState: BarrierState;
  modbusHost: string;
  modbusPort: number;
  modbusUnitId: number;
  openCoil: number;
  closeCoil: number;
  sensorRegister: number;
  barrierHoldDelay: number;
  ocrConfidenceMin: number;
  autoOpenThreshold: number;
  readsToday: number;
  lastOcrConfidence: number | null;
  lastPlate: string | null;
  lastVehicleType: string | null;
  lastReadAt: string | null;
  createdAt: string;
}

export interface RegisteredVehicleRecord {
  id: number;
  plateNumber: string;
  ownerName: string;
  vehicleType: string;
  vehicleColorHex: string;
  accessStatus: AccessStatus;
  notes: string;
  validUntil: string | null;
}

export interface ParkingSessionRecord {
  id: number;
  plateNumber: string;
  vehicleId: number | null;
  entryGateId: number | null;
  exitGateId: number | null;
  entryTime: string;
  exitTime: string | null;
  durationSeconds: number | null;
  status: ParkingSessionStatus;
  entrySnapshotKey: string | null;
  exitSnapshotKey: string | null;
}

export interface DetectionLogRecord {
  id: number;
  gateId: number;
  sessionId: number | null;
  plateNumber: string;
  ocrConfidence: number;
  vehicleType: string;
  vehicleColorHex: string;
  vehicleBboxJson: string;
  plateBboxJson: string;
  fullFrameKey: string;
  plateCropKey: string;
  decisionStatus: AccessStatus;
  modbusAction: string;
  latencyMs: number;
  detectedAt: string;
  telemetryJson?: string | null;
}

export type SystemLogLevel = 'INFO' | 'WARN' | 'ERROR' | 'AUDIT';

export interface SystemLogRecord {
  id: number;
  traceId: string;
  level: SystemLogLevel;
  component: string;
  gateId: number | null;
  gateCode: string | null;
  message: string;
  contextJson: string | null;
  createdAt: string;
}

export interface PipelineMetricsSnapshot {
  uptimeSec: number;
  memoryRssMb: number;
  heapUsedMb: number;
  activeStreams: number;
  inFlightInference: number;
  maxConcurrentInference: number;
  circuitBreakerState: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
  counters: {
    framesSampled: number;
    framesMotionSkipped: number;
    framesMotionPassed: number;
    inferenceTotal: number;
    inferenceDetected: number;
    inferenceErrors: number;
    inferenceRetries: number;
    cooldownSkipped: number;
    modbusCommandsTotal: number;
    modbusFailures: number;
    modbusSafetyBlocks: number;
    rustfsUploadsTotal: number;
    rustfsFailures: number;
  };
  latencyMs: {
    p50: number;
    p95: number;
    avg: number;
    samples: number;
  };
}

export interface DirectorySummaryStats {
  totalGates: number;
  activeGates: number;
  maintenanceGates: number;
  offlineGates: number;
  totalReadsToday: number;
  avgOcrConfidence: number;
  avgProcessTimeMs: number;
  activeAlarms: number;
  systemUptimePct: number;
}

export interface WsDetectionEvent {
  type: 'detection:new';
  payload: {
    gateId: number;
    gateCode: string;
    traceId?: string;
    log: DetectionLogRecord;
    session: ParkingSessionRecord | null;
    vehicleBbox: BBox;
    plateBbox: BBox;
    telemetry: VehicleTelemetry;
    barrierState: BarrierState;
  };
}

export interface WsBarrierEvent {
  type: 'gate:barrier';
  payload: {
    gateId: number;
    barrierState: BarrierState;
    modbusAction: string;
    timestamp: string;
    acknowledged: boolean;
    error?: string;
    traceId?: string;
  };
}

export interface WsGateUpdatedEvent {
  type: 'gate:updated';
  payload: GateRecord;
}

export interface WsTelemetryTickEvent {
  type: 'pipeline:tick';
  payload: {
    gateId: number;
    fps: number;
    queueDepth: number;
    rtspConnected: boolean;
    rustfsConnected: boolean;
    motionSkipped?: number;
    lastError?: string;
    timestamp: string;
  };
}

export interface WsSystemLogEvent {
  type: 'system:log';
  payload: SystemLogRecord;
}

export type WsEvent =
  | WsDetectionEvent
  | WsBarrierEvent
  | WsGateUpdatedEvent
  | WsTelemetryTickEvent
  | WsSystemLogEvent;
