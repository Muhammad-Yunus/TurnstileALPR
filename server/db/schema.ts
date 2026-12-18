import {
  pgTable,
  serial,
  text,
  integer,
  doublePrecision,
  timestamp,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const gates = pgTable(
  'gates',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    code: text('code').notNull(),
    laneDirection: text('lane_direction').notNull().default('IN'),
    rtspUrl: text('rtsp_url').notNull(),
    webrtcUrl: text('webrtc_url').notNull(),
    thumbnailUrl: text('thumbnail_url').notNull(),
    status: text('status').notNull().default('ONLINE'),
    barrierState: text('barrier_state').notNull().default('CLOSED'),
    modbusHost: text('modbus_host').notNull().default('127.0.0.1'),
    modbusPort: integer('modbus_port').notNull().default(502),
    modbusUnitId: integer('modbus_unit_id').notNull().default(1),
    openCoil: integer('open_coil').notNull().default(0),
    closeCoil: integer('close_coil').notNull().default(1),
    sensorRegister: integer('sensor_register').notNull().default(100),
    barrierHoldDelay: doublePrecision('barrier_hold_delay').notNull().default(5.0),
    ocrConfidenceMin: doublePrecision('ocr_confidence_min').notNull().default(0.85),
    autoOpenThreshold: doublePrecision('auto_open_threshold').notNull().default(0.9),
    readsToday: integer('reads_today').notNull().default(0),
    lastOcrConfidence: doublePrecision('last_ocr_confidence'),
    lastPlate: text('last_plate'),
    lastVehicleType: text('last_vehicle_type'),
    lastReadAt: timestamp('last_read_at', { mode: 'string' }),
    createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('gates_code_idx').on(table.code),
    index('gates_status_idx').on(table.status),
  ]
);

export const registeredVehicles = pgTable(
  'registered_vehicles',
  {
    id: serial('id').primaryKey(),
    plateNumber: text('plate_number').notNull(),
    ownerName: text('owner_name').notNull(),
    vehicleType: text('vehicle_type').notNull(),
    vehicleColorHex: text('vehicle_color_hex').notNull().default('#2B2D30'),
    accessStatus: text('access_status').notNull().default('REGISTERED'),
    notes: text('notes').notNull().default(''),
    validUntil: timestamp('valid_until', { mode: 'string' }),
  },
  (table) => [uniqueIndex('registered_vehicles_plate_idx').on(table.plateNumber)]
);

export const parkingSessions = pgTable(
  'parking_sessions',
  {
    id: serial('id').primaryKey(),
    plateNumber: text('plate_number').notNull(),
    vehicleId: integer('vehicle_id').references(() => registeredVehicles.id, {
      onDelete: 'set null',
    }),
    entryGateId: integer('entry_gate_id').references(() => gates.id, {
      onDelete: 'set null',
    }),
    exitGateId: integer('exit_gate_id').references(() => gates.id, {
      onDelete: 'set null',
    }),
    entryTime: timestamp('entry_time', { mode: 'string' }).notNull().defaultNow(),
    exitTime: timestamp('exit_time', { mode: 'string' }),
    durationSeconds: integer('duration_seconds'),
    status: text('status').notNull().default('IN_PARK'),
    entrySnapshotKey: text('entry_snapshot_key'),
    exitSnapshotKey: text('exit_snapshot_key'),
  },
  (table) => [
    index('parking_sessions_plate_idx').on(table.plateNumber),
    index('parking_sessions_status_idx').on(table.status),
  ]
);

export const detectionLogs = pgTable(
  'detection_logs',
  {
    id: serial('id').primaryKey(),
    gateId: integer('gate_id')
      .notNull()
      .references(() => gates.id, { onDelete: 'cascade' }),
    sessionId: integer('session_id').references(() => parkingSessions.id, {
      onDelete: 'set null',
    }),
    plateNumber: text('plate_number').notNull(),
    ocrConfidence: doublePrecision('ocr_confidence').notNull(),
    vehicleType: text('vehicle_type').notNull(),
    vehicleColorHex: text('vehicle_color_hex').notNull().default('#2B2D30'),
    vehicleBboxJson: text('vehicle_bbox_json').notNull(),
    plateBboxJson: text('plate_bbox_json').notNull(),
    fullFrameKey: text('full_frame_key').notNull(),
    plateCropKey: text('plate_crop_key').notNull(),
    decisionStatus: text('decision_status').notNull(),
    modbusAction: text('modbus_action').notNull().default('NONE'),
    latencyMs: integer('latency_ms').notNull().default(240),
    detectedAt: timestamp('detected_at', { mode: 'string' }).notNull().defaultNow(),
    telemetryJson: text('telemetry_json'),
  },
  (table) => [
    index('detection_logs_gate_idx').on(table.gateId),
    index('detection_logs_plate_idx').on(table.plateNumber),
    index('detection_logs_detected_at_idx').on(table.detectedAt),
  ]
);

export const systemLogs = pgTable(
  'system_logs',
  {
    id: serial('id').primaryKey(),
    traceId: text('trace_id').notNull(),
    level: text('level').notNull().default('INFO'),
    component: text('component').notNull(),
    gateId: integer('gate_id').references(() => gates.id, { onDelete: 'set null' }),
    gateCode: text('gate_code'),
    message: text('message').notNull(),
    contextJson: text('context_json'),
    createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
  },
  (table) => [
    index('system_logs_trace_idx').on(table.traceId),
    index('system_logs_level_idx').on(table.level),
    index('system_logs_created_at_idx').on(table.createdAt),
  ]
);
